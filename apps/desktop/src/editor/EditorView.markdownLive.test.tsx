// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolynEditor, type FolynEditorHandle } from './EditorView';
import { useAppearanceStore } from '@/store/appearanceStore';
import { EditorView, getDrawSelectionConfig, RectangleMarker } from '@codemirror/view';

// markdownLiveBlocksExtension's container widget (追加六) transitively
// imports VaultImage → ExcalidrawPreview, whose @excalidraw import breaks
// under jsdom — the standard mock every MarkdownPreview test installs.
vi.mock('@/components/file-types/excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));


afterEach(() => {
  cleanup();
  // Zoom tests below write the shared persisted value; keep them isolated.
  useAppearanceStore.getState().setMdPreviewZoom(1);
});

it('retains the document, selection, and undo history when switching between live editing and source', () => {
  const ref = createRef<FolynEditorHandle>();
  const onChange = vi.fn();
  const content = 'Introduction\r\n\r\n## Timeout\r\n\r\nSet to **10 seconds**.';
  const props = { ref, tabId: 'review-tab', filePath: 'review.md', initialContent: content, onChange };
  const { rerender } = render(<FolynEditor {...props} markdownLive />);
  const view = ref.current?.getView();
  if (!view) throw new Error('Editor did not mount');
  expect(view.dom.classList.contains('cm-markdown-live')).toBe(true);

  const from = view.state.doc.toString().indexOf('10 seconds');
  act(() => view.dispatch({ changes: { from, to: from + 2, insert: '30' }, selection: { anchor: from + 2 } }));
  const edited = content.replace('10 seconds', '30 seconds');
  expect(onChange).toHaveBeenLastCalledWith(edited);

  rerender(<FolynEditor {...props} initialContent={edited} />);
  expect(ref.current?.getView()).toBe(view);
  expect(view.dom.classList.contains('cm-markdown-live')).toBe(false);
  expect(view.state.selection.main.head).toBe(from + 2);
  act(() => { expect(undo(view)).toBe(true); });
  expect(onChange).toHaveBeenLastCalledWith(content);
});

it('updates the normalized source range when a CRLF document changes externally', () => {
  const ref = createRef<FolynEditorHandle>();
  const onChange = vi.fn();
  render(<FolynEditor ref={ref} filePath="review.md" initialContent={'First\r\nSecond\r\nThird'} onChange={onChange} />);
  const view = ref.current?.getView();
  if (!view) throw new Error('Editor did not mount');

  act(() => ref.current?.replaceContent('First\r\nChanged\r\nThird'));
  expect(view.state.doc.toString()).toBe('First\nChanged\nThird');
  expect(onChange).toHaveBeenLastCalledWith('First\r\nChanged\r\nThird');
});

it('reveals a rendered table at a find target through the editor handle', () => {
  const ref = createRef<FolynEditorHandle>();
  const doc = '# Review\n\n| A | B |\n| --- | --- |\n| x | y |\n\nEnd';
  const onChange = vi.fn();
  render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={onChange} markdownLive />);
  const view = ref.current?.getView();
  if (!view) throw new Error('Editor did not mount');
  const from = doc.indexOf('y');
  act(() => view.dispatch({ selection: { anchor: from, head: from + 1 } }));
  // A find-range selection alone never swaps the grid to source.
  expect(view.dom.querySelector('.cm-live-table')).not.toBeNull();

  act(() => { expect(ref.current?.revealLiveSource?.(from, from + 1)).toBe(true); });
  expect(view.dom.querySelector('.cm-live-table')).toBeNull();
  expect(view.dom.textContent).toContain('| x | y |');

  act(() => view.dispatch({ selection: { anchor: 0 } }));
  expect(view.dom.querySelector('.cm-live-table')).not.toBeNull();
});

it.each(['rendered code', 'opening fence', 'code content', 'closing fence'])('selects the current block before the whole document from %s', (entry) => {
  const before = '# Review\n\n';
  const block = '  ~~~js\n  const value = 1;\n  ~~~   ';
  const doc = `${before}${block}\n\nKeep reading.\n\n\`\`\`\nOther block\n\`\`\``;
  const ref = createRef<FolynEditorHandle>();
  const props = { ref, filePath: 'review.md', initialContent: doc, onChange: vi.fn() };
  const { rerender } = render(<FolynEditor {...props} markdownLive />);
  const view = ref.current?.getView();
  if (!view) throw new Error('Editor did not mount');

  if (entry === 'rendered code') {
    const preview = view.dom.querySelector('.cm-live-block-code .code-block-scroll code');
    if (!preview) throw new Error('Code block did not render');
    // Real browsers deliver the full gesture (mousedown -> mouseup -> click)
    // before Cmd+A. The mousedown must stay inside the widget: once it leaks
    // to contentDOM, ancestor handlers can move focus or selection off the
    // widget before the display's click listener focuses it, which leaves
    // Mod-a dead in real browsers (jsdom cannot reproduce that focus dance,
    // so also assert directly that the gesture does not bubble out).
    const display = preview.closest<HTMLElement>('.cm-live-preview-display');
    if (!display) throw new Error('Code preview display did not mount');
    const leakedToEditor = vi.fn();
    view.contentDOM.addEventListener('mousedown', leakedToEditor);
    fireEvent.mouseDown(display);
    fireEvent.mouseUp(display);
    fireEvent.click(display);
    view.contentDOM.removeEventListener('mousedown', leakedToEditor);
    expect(leakedToEditor).not.toHaveBeenCalled();
  } else {
    const edit = view.dom.querySelector('.cm-live-block-code .cm-live-block-edit');
    if (!edit) throw new Error('Code block source action did not mount');
    fireEvent.click(edit);
    if (entry === 'code content') {
      act(() => view.dispatch({ selection: { anchor: doc.indexOf('value') } }));
    } else if (entry === 'closing fence') {
      act(() => view.dispatch({ selection: { anchor: before.length + block.length } }));
    }
  }

  const selectAll = (target: Element) => fireEvent.keyDown(target, { key: 'a', ctrlKey: true });
  selectAll(document.activeElement === document.body ? view.contentDOM : document.activeElement!);
  expect(view.state.selection.main).toMatchObject({ from: before.length, to: before.length + block.length });
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(block);
  expect(view.state.doc.toString()).toBe(doc);

  selectAll(view.contentDOM);
  expect(view.state.selection.main).toMatchObject({ from: 0, to: doc.length });

  act(() => view.dispatch({ selection: { anchor: doc.indexOf('Keep reading.') } }));
  selectAll(view.contentDOM);
  expect(view.state.selection.main).toMatchObject({ from: 0, to: doc.length });

  rerender(<FolynEditor {...props} />);
  act(() => view.dispatch({ selection: { anchor: doc.indexOf('const') } }));
  selectAll(view.contentDOM);
  expect(view.state.selection.main).toMatchObject({ from: 0, to: doc.length });
});

it.each(['focused', 'blurred'])('commits the final input after composition in a %s table cell', async (focus) => {
  const ref = createRef<FolynEditorHandle>();
  const onChange = vi.fn();
  const content = '| Endpoint | Timeout |\n| --- | --- |\n| GET /orders | 10 秒 |';
  render(<FolynEditor ref={ref} filePath="review.md" initialContent={content} onChange={onChange} markdownLive />);
  const view = ref.current?.getView();
  if (!view) throw new Error('Editor did not mount');
  const cell = view.dom.querySelector('tbody td:nth-child(2)');
  if (!cell) throw new Error('Table did not mount');
  fireEvent.click(cell);
  const input = view.dom.querySelector('tbody textarea');
  if (!(input instanceof HTMLTextAreaElement)) throw new Error('Cell did not enter editing');

  fireEvent.compositionStart(input);
  fireEvent.input(input, { target: { value: 'san' } });
  const pending = ref.current?.commitPendingEdit?.();
  expect(pending).toBeInstanceOf(Promise);
  expect(onChange).not.toHaveBeenCalled();

  await act(async () => {
    if (focus === 'blurred') input.blur();
    fireEvent.compositionEnd(input, { data: '三十秒' });
    fireEvent.input(input, { target: { value: '三十秒' } });
    expect(await pending).toBe(true);
  });
  expect(onChange).toHaveBeenLastCalledWith(content.replace('10 秒', '三十秒'));
});

it('settles a pending operation when a composing editor is destroyed', async () => {
  const ref = createRef<FolynEditorHandle>();
  const { unmount } = render(<FolynEditor ref={ref} filePath="review.md" initialContent="Draft" markdownLive />);
  const view = ref.current?.getView();
  if (!view) throw new Error('Editor did not mount');
  fireEvent.compositionStart(view.contentDOM);
  const pending = ref.current?.commitPendingEdit?.();
  expect(pending).toBeInstanceOf(Promise);
  unmount();
  expect(await pending).toBe(false);
});

// PRD §12 — live-view zoom: same interactions and the same persisted value
// (appearanceStore.mdPreviewZoom) as the reading view. The hook owns the
// `--md-zoom` CSS var on the scroller; markdown-preview.css turns it into a
// `zoom` on the .cm-scroller itself (it reads its own var, §13.1's layer
// fix). jsdom has no layout, so the tests
// assert the var (the CSS side is a selector + var read, no JS). The mount
// also exercises the jsdom ResizeObserver guard around the content observer.
describe('live-view zoom (PRD §12)', () => {
  function scrollerZoom(view: EditorView): string {
    return view.scrollDOM.style.getPropertyValue('--md-zoom');
  }

  it('applies the shared zoom var to the scroller and persists keyboard zoom in live mode', () => {
    useAppearanceStore.getState().setMdPreviewZoom(1);
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="doc.md" initialContent="# Doc\n\nbody" onChange={() => {}} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');

    // Zoom anchor chain: var lands on the scroller (view.scrollDOM), and the
    // zoomed element (.cm-scroller itself) is where the var is read.
    expect(view.scrollDOM.classList.contains('cm-scroller')).toBe(true);
    expect(scrollerZoom(view)).toBe('1');
    expect(view.scrollDOM.querySelector('.cm-content')).toBeTruthy();

    // jsdom's navigator.platform is not Mac → primaryMod = 'Ctrl' → the
    // prefsStore default zoom-in shortcut is Ctrl+=.
    fireEvent.keyDown(window, { key: '=', ctrlKey: true });
    expect(scrollerZoom(view)).toBe('1.2');
    // Keyboard zoom commits the shared store value immediately (no easing).
    expect(useAppearanceStore.getState().mdPreviewZoom).toBe(1.2);

    // Reset (Ctrl+0) snaps back and un-zooms the scroller.
    fireEvent.keyDown(window, { key: '0', ctrlKey: true });
    expect(scrollerZoom(view)).toBe('1');
    expect(useAppearanceStore.getState().mdPreviewZoom).toBe(1);
  });

  it('restores the shared zoom value from the store on live mount', () => {
    useAppearanceStore.getState().setMdPreviewZoom(1.5);
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="doc.md" initialContent="# Doc" markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(scrollerZoom(view)).toBe('1.5');
  });

  it('leaves source mode unaffected (no var, shortcuts inert)', () => {
    useAppearanceStore.getState().setMdPreviewZoom(1);
    const ref = createRef<FolynEditorHandle>();
    const props = { ref, tabId: 't', filePath: 'doc.md', initialContent: '# Doc', onChange: () => {} };
    const { rerender } = render(<FolynEditor {...props} />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');

    fireEvent.keyDown(window, { key: '=', ctrlKey: true });
    expect(scrollerZoom(view)).toBe('');
    expect(useAppearanceStore.getState().mdPreviewZoom).toBe(1);

    // Leaving live mode removes the var with the listener (source geometry
    // falls back to the editor font size).
    rerender(<FolynEditor {...props} markdownLive />);
    rerender(<FolynEditor {...props} />);
    expect(scrollerZoom(view)).toBe('');
  });
});

it.each([
  {
    margins: 'both margins',
    anchor: 15, head: 2,
    expected: [
      { left: 70, top: 0, width: 80, height: 20 },
      { left: 50, top: 20, width: 50, height: 20 },
    ],
  },
  {
    margins: 'only the right margin',
    anchor: 45, head: 24,
    // Selecting from row five back to row three must leave rows one and
    // two untouched and cover the full width of row four.
    expected: [
      { left: 90, top: 40, width: 60, height: 20 },
      { left: 50, top: 60, width: 100, height: 20 },
      { left: 50, top: 80, width: 50, height: 20 },
    ],
  },
])('draws wrapped Live selections when WebKit returns offset zero at $margins', ({ margins, anchor, head, expected }) => {
  // jsdom has no layout. Model five rows of ten characters in a centered column.
  useAppearanceStore.getState().setMdPreviewZoom(1.5);
  const hit = vi.spyOn(EditorView.prototype, 'posAtCoords').mockImplementation(({ x, y }) =>
    Math.floor(y / 20) * 10 + (x < 100 ? 0 : 10));
  const ref = createRef<FolynEditorHandle>();
  try {
    render(<FolynEditor ref={ref} filePath="doc.md" initialContent={'0123456789'.repeat(5)} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    act(() => view.dispatch({ selection: { anchor, head }, userEvent: 'select.pointer' }));
    const line = view.contentDOM.querySelector<HTMLElement>('.cm-line')!;
    line.style.cssText = 'padding: 0px; text-indent: 0px';
    const marginHit = document.createRange();
    marginHit.setStart(line.firstChild!, 0);
    Object.defineProperty(document, 'caretRangeFromPoint', {
      configurable: true,
      value: (x: number) => margins === 'both margins' || x > 100 ? marginHit : null,
    });
    vi.spyOn(view.dom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100));
    vi.spyOn(view.contentDOM, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 0, 100, 100));
    vi.spyOn(view, 'coordsAtPos').mockImplementation((pos, side = 1) => {
      const row = Math.floor(Math.max(0, side < 0 ? pos - 1 : pos) / 10);
      return new DOMRect(50 + (pos - row * 10) * 10, row * 20, 0, 20);
    });
    const rectangles = RectangleMarker.forRange(view, 'cm-selectionBackground', view.state.selection.main);
    expect(rectangles.filter(r => r.height > 0)).toMatchObject(expected);
  } finally {
    hit.mockRestore();
    Reflect.deleteProperty(document, 'caretRangeFromPoint');
  }
});

it('hides the extra range cursor only in live editing', () => {
  const ref = createRef<FolynEditorHandle>();
  const props = { ref, filePath: 'doc.md', initialContent: 'Example' };
  const { rerender } = render(<FolynEditor {...props} markdownLive />);
  const view = ref.current!.getView()!;
  expect(getDrawSelectionConfig(view.state).drawRangeCursor).toBe(false);
  rerender(<FolynEditor {...props} />);
  expect(getDrawSelectionConfig(view.state).drawRangeCursor).toBe(true);
});

// 12-05 — container directives in the FULL app assembly (FolynEditor +
// markdownLive = all live extensions together). Migrated from
// ScratchContainerAssembly: exact template shapes users insert via the
// slash/command templates (a leading heading keeps the container clear of
// the doc-start cursor so the selection boundary does not classify it as
// source), the cursor-boundary contract, and the remark-alignment
// regressions (unclosed containers run to the parent's end; in-list
// containers render with the recorded base stripped) where the old scanner
// showed source while the reading view rendered a container.
describe('container directives in the full app assembly (12-05)', () => {
  const HEAD = '# Review\n\n';
  const TEMPLATES: Array<[string, string]> = [
    ['callout with attributes', HEAD + ':::callout{type="info" title="提示"}\n在此输入内容\n:::'],
    ['nested ::::tabs template', HEAD + '::::tabs\n:::tab{label="macOS"}\nmacOS 安装说明\n:::\n:::tab{label="Windows"}\nWindows 安装说明\n:::\n::::'],
    ['nested ::::steps template', HEAD + '::::steps\n:::step{title="准备工作"}\n安装依赖和配置环境\n:::\n:::step{title="开始实施"}\n编写核心代码\n:::\n::::'],
    ['CRLF document', '# Review\r\n\r\n:::callout\r\n内容\r\n:::\r\n\r\nKeep reading.'],
    ['container inside a list item', '- item\n  :::callout\n  内容\n  :::'],
  ];

  it.each(TEMPLATES)('renders template shape: %s', (_, doc) => {
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(view.dom.querySelector('.cm-live-block-container')).not.toBeNull();
    expect(view.dom.textContent).not.toContain(':::');
  });

  it('renders a container after switching source → live (compartment reconfigure path)', () => {
    const ref = createRef<FolynEditorHandle>();
    const doc = '# Review\n\n:::callout\n**注意** 内容\n:::\n\nKeep reading.';
    const props = { ref, filePath: 'review.md', initialContent: doc, onChange: vi.fn() };
    const { rerender } = render(<FolynEditor {...props} />);
    expect(ref.current?.getView()?.dom.querySelector('.cm-live-block-container')).toBeNull();
    rerender(<FolynEditor {...props} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(view.dom.querySelector('.cm-live-block-container')).not.toBeNull();
    expect(view.dom.textContent).not.toContain(':::callout');
  });

  it('renders a container in a document with frontmatter', () => {
    const ref = createRef<FolynEditorHandle>();
    const doc = '---\ntitle: Test\n---\n\n# Review\n\n:::callout\n**注意** 内容\n:::\n\nKeep reading.';
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(view.dom.querySelector('.cm-live-block-container')).not.toBeNull();
    expect(view.dom.textContent).not.toContain(':::callout');
  });

  it('keeps a container rendered for the caret and a selection, opening source from its action', () => {
    const doc = ':::callout{type="info" title="提示"}\n在此输入内容\n:::\n\nTrailing text.';
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(view.dom.querySelector('.cm-live-block-container')).not.toBeNull();
    act(() => view.dispatch({ selection: { anchor: 0, head: doc.indexOf('在此输入内容') } }));
    expect(view.dom.querySelector('.cm-live-block-container')).not.toBeNull();
    act(() => view.dom.querySelector<HTMLButtonElement>('.cm-live-block-container .cm-live-block-edit')!.click());
    expect(view.dom.querySelector('.cm-live-block-container')).toBeNull();
    expect(view.dom.textContent).toContain(':::callout');
    act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
    expect(view.dom.querySelector('.cm-live-block-container')).not.toBeNull();
    expect(view.dom.textContent).not.toContain(':::');
  });

  it('renders unclosed inner tabs through the outer container (remark runs them to the parent end)', () => {
    // remark ground truth (ScratchRemarkContainers case C): the single
    // final `:::` closes only the innermost tab B; tabs and tab A stay
    // open and run to the parent (document) end — the reading view
    // RENDERS them. The live view emits the same outermost range instead
    // of dropping it to source.
    const doc = HEAD + [':::tabs', ':::tab{label="A"}', 'A content', ':::tab{label="B"}', 'B content', ':::'].join('\n') + '\n\nTrailing text.';
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    const host = view.dom.querySelector<HTMLElement>('.cm-live-block-container');
    expect(host).not.toBeNull();
    expect(host.querySelector('.docmd-tabs')).not.toBeNull();
    expect(host.querySelector('.docmd-tab-btn')?.textContent).toContain('A');
    expect(host.textContent).toContain('B content');
    // remark puts the trailing text inside the (unclosed) tabs container —
    // the live view renders the same block, so no fence source is visible.
    expect(host.textContent).toContain('Trailing text.');
    expect(view.dom.textContent).not.toContain(':::tabs');
  });

  it('renders a 4-space indented container inside a nested list (remark case D)', () => {
    // remark ground truth: the callout fence sits exactly at the nested
    // item's content column — a container inside the item. The live view
    // records that column as the block base, strips it before rendering,
    // and restores it on write-back.
    const doc = HEAD + ['- item', '  - nested', '    :::callout', '    内容', '    :::'].join('\n');
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(view.dom.querySelector('.cm-live-block-container .docmd-callout')).not.toBeNull();
    expect(view.dom.textContent).not.toContain(':::');
  });

  it('keeps a ::::tabs container whose close fence has fewer colons rendered to the doc end', () => {
    // remark ground truth: `:::` cannot close `::::tabs` — it is content,
    // and the unclosed container runs to the document end. The reading
    // view renders the container; the live view must too.
    const doc = HEAD + '::::tabs\ncontent\n:::\ntrailing';
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(view.dom.querySelector('.cm-live-block-container')).not.toBeNull();
    expect(view.dom.textContent).toContain('trailing');
    expect(view.dom.textContent).not.toContain('::::tabs');
  });

  it('renders space-style tab lines as content like remark (only one tabs directive)', () => {
    // remark ground truth (ScratchRemarkContainers case B): `:::tab 苹果`
    // (space between name and text) is NOT a directive — it renders as
    // text INSIDE the one real container. The live view goes through the
    // same pipeline, so the space-style lines appear as content, not as
    // live source next to a half-rendered container.
    const doc = HEAD + [':::tabs', ':::tab 苹果', '苹果内容', ':::', ':::tab 香蕉', '香蕉内容', ':::', ':::'].join('\n');
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    const host = view.dom.querySelector<HTMLElement>('.cm-live-block-container');
    expect(host).not.toBeNull();
    expect(host.querySelector('.docmd-tabs')).not.toBeNull();
    expect(host.textContent).toContain('苹果内容');
    // The real fence is hidden by the widget; the space-style line shows
    // as the same text remark renders in the reading view.
    expect(view.dom.textContent).not.toContain(':::tabs\n');
  });

  it('aligns struck ordered markers while keeping ordinary continuations indented', () => {
    const doc = '1. Prepare\n~~2. Draft~~\n~~3. Review~~\n~~4. Check~~\n5. Publish\n~~6. Verify~~\n~~7. Follow up~~\nOrdinary continuation.';
    const ref = createRef<FolynEditorHandle>();
    render(<FolynEditor ref={ref} filePath="review.md" initialContent={doc} onChange={vi.fn()} markdownLive />);
    const view = ref.current?.getView();
    if (!view) throw new Error('Editor did not mount');
    expect(view.dom.querySelectorAll('.cm-live-list-item')).toHaveLength(7);
    const struckMarkers = view.dom.querySelectorAll('.cm-live-list-item .cm-live-list-marker-struck');
    expect(Array.from(struckMarkers, (marker) => marker.textContent)).toEqual(['2.', '3.', '4.', '6.', '7.']);
    const continuations = view.dom.querySelectorAll('.cm-live-list-continuation:not(.cm-live-list-item)');
    expect(continuations).toHaveLength(1);
    expect(continuations[0].textContent).toBe('Ordinary continuation.');
  });
});

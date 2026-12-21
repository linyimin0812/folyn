// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { history, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { markdownLiveBlocksExtension, restoreContainerIndent, stripContainerIndent } from './MarkdownLiveBlocksExtension';
import { markdownLiveSourceExtension } from './markdownLiveSource';
import { markdownLivePreviewExtension } from './MarkdownLivePreviewExtension';

// previewComponentMap (the container widget's component map) transitively
// imports VaultImage → ExcalidrawPreview, whose @excalidraw import breaks
// under jsdom — the same mock every MarkdownPreview test installs.
vi.mock('@/components/file-types/excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));

vi.mock('@folyn/container-extensions', async (importOriginal) => ({
  ...await importOriginal<typeof import('@folyn/container-extensions')>(),
  useMermaidSvg: () => mermaidState,
}));

// Default: render failure, so tests that don't care about diagrams see the
// error path. The happy-path test opts into a rendered SVG.
const mermaidState: { svg: string | null; error: string | null } = { svg: null, error: 'Invalid diagram' };

// jsdom doesn't implement blob URLs; LiveDiagram only needs a stable one.
if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:mock-url';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

// CodeMirror can measure a text range on an animation frame during an async test.
const needsRangeRects = typeof Range.prototype.getClientRects !== 'function';
beforeAll(() => {
  if (needsRangeRects) Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
});
afterAll(() => {
  if (needsRangeRects) Reflect.deleteProperty(Range.prototype, 'getClientRects');
});

let editor: EditorView | undefined;

afterEach(async () => {
  mermaidState.svg = null;
  mermaidState.error = 'Invalid diagram';
  await act(async () => { editor?.destroy(); });
  editor = undefined;
});

it('renders display and inline math outside the active source range', async () => {
  const doc = '# Review\n\nA timeout is $2+2$s.\n\n$$\nx^2\n$$\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  expect(editor!.dom.querySelector('.cm-live-inline-edit mjx-container')).not.toBeNull();
  const formula = editor!.dom.querySelector('.cm-live-block mjx-container');
  expect(formula).not.toBeNull();
  const prefix = 'Edited ';
  await act(async () => { editor!.dispatch({ changes: { from: 2, insert: prefix } }); });
  expect(editor!.dom.querySelector('.cm-live-block mjx-container')).toBe(formula);
  await act(async () => { editor!.dom.querySelector<HTMLButtonElement>('.cm-live-block-edit')!.click(); });
  expect(editor!.dom.querySelector('.cm-live-block')).toBeNull();
  expect(editor!.state.selection.main.head).toBe(doc.indexOf('$$') + prefix.length);
  expect(editor!.state.doc.toString()).toBe('# ' + prefix + doc.slice(2));
});

it.each(['', ' width=300'])('sizes Mermaid from its container instead of the SVG viewBox (%s)', async (size) => {
  mermaidState.svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><path d="M0 0h120v40H0z"/></svg>';
  mermaidState.error = null;
  const doc = '# Review\n\n```mermaid' + size + '\ngraph TD; A-->B;\n```\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // LiveDiagram renders the SVG through a blob <img class="cm-live-diagram">
  // (the selector [data-theme="dark"] .cm-markdown-live .cm-live-diagram
  // inverts in dark mode, mirroring the reading view's MermaidBlock filter).
  const img = editor!.dom.querySelector<HTMLImageElement>('.cm-live-diagram');
  expect(img).not.toBeNull();
  expect(img!.getAttribute('src')).toMatch(/^blob:/);
  expect(img!.hasAttribute('width')).toBe(false);
  expect(img!.parentElement?.style.width).toBe(size ? '300px' : '');
  await act(async () => { editor!.dom.querySelector<HTMLButtonElement>('.cm-live-block-edit')!.click(); });
  expect(editor!.dom.querySelector('.cm-live-diagram')).toBeNull();
  expect(editor!.state.doc.toString()).toBe(doc);
});

it('leaves a Mermaid source entry point when diagram rendering fails', async () => {
  const doc = '# Review\n\n```mermaid\nnot a valid diagram\n```\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  expect(editor!.dom.querySelector('.cm-live-block-error')?.textContent).toBe('Invalid diagram');
  await act(async () => { editor!.dom.querySelector<HTMLButtonElement>('.cm-live-block-edit')!.click(); });
  expect(editor!.state.selection.main.head).toBe(doc.indexOf('```'));
  expect(editor!.state.doc.toString()).toBe(doc);
});

it('uses the reading code layout and syntax highlighting until the source is opened', async () => {
  const doc = '# Review\n\n ```js\n const timeout = 30;\n console.log(timeout);\n ```\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const block = editor!.dom.querySelector<HTMLElement>('.cm-live-block-code');
  expect(block?.querySelector('.code-block-header .code-block-lang')?.textContent).toBe('js');
  expect(block?.querySelector('.code-block-scroll code .hljs-keyword')?.textContent).toBe('const');
  expect(block?.querySelectorAll('.code-ln')).toHaveLength(2);
  expect(block?.querySelector('pre')?.textContent).toBe('const timeout = 30;\nconsole.log(timeout);\n');

  await act(async () => { block?.querySelector<HTMLButtonElement>('.cm-live-block-edit')?.click(); });
  expect(editor!.dom.querySelector('.cm-live-block-code')).toBeNull();
  expect(editor!.state.selection.main.head).toBe(doc.indexOf(' ```'));
  expect(editor!.state.doc.toString()).toBe(doc);
});

it.each(['js', ''])('keeps the clicked code block in place when the line above shrinks (%s)', async (language) => {
  const doc = 'Intro\n\n```' + language + '\nfoo()\n\n```\n\nEnd';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, selection: { anchor: doc.indexOf('\n\n') + 1 },
      extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLivePreviewExtension('review.md'), markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const view = editor!;
  const block = view.dom.querySelector<HTMLElement>('.cm-live-block-code')!;
  expect(block.querySelectorAll('.code-ln')).toHaveLength(2);
  vi.spyOn(block, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 200, 600, 150));
  await act(async () => {
    block.querySelector<HTMLButtonElement>('.cm-live-block-edit')!.click();
    const fence = view.dom.querySelector<HTMLElement>('.cm-live-code-start')!;
    expect(Array.from(view.dom.querySelectorAll('[data-code-line]'), el => el.getAttribute('data-code-line'))).toEqual(['1', '2']);
    vi.spyOn(fence, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 180, 600, 60));
    vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400));
    vi.spyOn(view, 'scaleY', 'get').mockReturnValue(2);
    view.scrollDOM.scrollTop = 100;
    // jsdom has no layout. Run the handler at CM's post-measurement boundary.
    const handleScroll = () => view.state.facet(EditorView.scrollHandler).some(handler =>
      handler(view, view.state.selection.main, { x: 'nearest', y: 'nearest', xMargin: 5, yMargin: 5 }));
    expect(handleScroll()).toBe(true);
    expect(view.scrollDOM.scrollTop).toBe(90);
    expect(handleScroll()).toBe(false);
  });
  expect(view.hasFocus).toBe(true);
  expect(view.state.doc.toString()).toBe(doc);
});

it.each([
  { position: 'between paragraphs', tail: '\n\nKeep reading.', remaining: '\nKeep reading.' },
  { position: 'at the end of the document', tail: '', remaining: '' },
])('deletes a rendered code block $position in a single undo step', async ({ tail, remaining }) => {
  const heading = '# Review\n\n';
  const block = '```js\nconst limit = 3;\n```   ';
  const doc = heading + block + tail;
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, history(), markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const remove = editor!.dom.querySelector<HTMLButtonElement>('.cm-live-block-code .cm-live-block-delete');
  if (!remove) throw new Error('Code block delete action did not mount');

  await act(async () => { editor!.dispatch({ changes: { from: 2, insert: 'Edited ' }, userEvent: 'input.type' }); });
  const updatedHeading = '# Edited Review\n\n';
  await act(async () => { remove.click(); });
  expect(editor!.state.doc.toString()).toBe(updatedHeading + remaining);
  expect(editor!.state.selection.main.head).toBe(updatedHeading.length);

  await act(async () => { expect(undo(editor!)).toBe(true); });
  expect(editor!.state.doc.toString()).toBe(updatedHeading + block + tail);
});

it('uses persisted image width and hides its metadata in the rendered block', async () => {
  const label = '![Example](https://example.test/test.png)<!-- width=180 -->';
  const doc = '# Review\n\n' + label + '\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const block = editor!.dom.querySelector<HTMLElement>('.cm-live-block-image');
  expect(block?.querySelector('img')?.getAttribute('width')).toBe('180');
  expect(editor!.dom.textContent).not.toContain('width=180');
  await act(async () => { block?.querySelector<HTMLButtonElement>('.cm-live-block-edit')?.click(); });
  expect(editor!.state.selection.main.head).toBe(doc.indexOf(label));
  expect(editor!.dom.textContent).toContain('width=180');
});

it('hides accumulated image width comments and uses the most recent width', async () => {
  // Regression shape from the pre-fix bug: fractional markers survived the
  // integer-only widthOnly test and accumulated next to the image, rendering
  // as raw visible text in the live view.
  const label = '![Example](https://example.test/test.png)<!-- width=720 --><!-- width=720.859375 --><!-- width=737.796875 -->';
  const doc = '# Review\n\n' + label + '\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const block = editor!.dom.querySelector<HTMLElement>('.cm-live-block-image');
  expect(block?.querySelector('img')?.getAttribute('width')).toBe('737.796875');
  expect(editor!.dom.textContent).not.toContain('width=720');
  expect(editor!.dom.textContent).not.toContain('width=737.796875');
  await act(async () => { block?.querySelector<HTMLButtonElement>('.cm-live-block-edit')?.click(); });
  expect(editor!.state.selection.main.head).toBe(doc.indexOf(label));
});

it('hides a single fractional image width comment and applies the width', async () => {
  const label = '![Example](https://example.test/test.png)<!-- width=640.5 -->';
  const doc = '# Review\n\n' + label + '\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const block = editor!.dom.querySelector<HTMLElement>('.cm-live-block-image');
  expect(block?.querySelector('img')?.getAttribute('width')).toBe('640.5');
  expect(editor!.dom.textContent).not.toContain('width=640.5');
});

it('renders two commented images on one line with their own widths and no visible comments', async () => {
  const line = '![a](https://example.test/a.png)<!-- width=100 --> ![b](https://example.test/b.png)<!-- width=200 -->';
  const doc = '# Review\n\n' + line + '\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const imgs = editor!.dom.querySelectorAll<HTMLImageElement>('.cm-live-inline-preview img');
  expect(imgs).toHaveLength(2);
  expect(imgs[0].getAttribute('width')).toBe('100');
  expect(imgs[1].getAttribute('width')).toBe('200');
  expect(editor!.dom.textContent).not.toContain('width=100');
  expect(editor!.dom.textContent).not.toContain('width=200');
});

it('hides the comment run but keeps trailing text after the image', async () => {
  const line = '![a](https://example.test/a.png)<!-- width=150 --> trailing note';
  const doc = '# Review\n\n' + line + '\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const img = editor!.dom.querySelector<HTMLImageElement>('.cm-live-inline-preview img');
  expect(img?.getAttribute('width')).toBe('150');
  expect(editor!.dom.textContent).toContain('trailing note');
  expect(editor!.dom.textContent).not.toContain('width=150');
});

it('hides a space-separated width comment after the image', async () => {
  const line = '![Example](https://example.test/test.png) <!-- width=150 -->';
  const doc = '# Review\n\n' + line + '\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const block = editor!.dom.querySelector<HTMLElement>('.cm-live-block-image');
  expect(block?.querySelector('img')?.getAttribute('width')).toBe('150');
  expect(editor!.dom.textContent).not.toContain('width=150');
});

it('re-renders the image with the new width when the marker is edited outside the selection', async () => {
  const label = '![Example](https://example.test/test.png)<!-- width=180 -->';
  const doc = '# Review\n\n' + label + '\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // The cursor stays in the heading (outside the decorated range) while the
  // marker value changes — source changes with the width, so the widget must
  // be rebuilt with the new value, never a stale width.
  const markerFrom = doc.indexOf('width=180');
  await act(async () => { editor!.dispatch({ changes: { from: markerFrom + 6, to: markerFrom + 9, insert: '320' } }); });
  const img = editor!.dom.querySelector<HTMLImageElement>('.cm-live-block-image img');
  expect(img?.getAttribute('width')).toBe('320');
  expect(editor!.dom.textContent).not.toContain('width=320');
});

it('renders an indented image with a comment run and trailing spaces', async () => {
  const doc = '# Review\n\n  ![Example](https://example.test/test.png)<!-- width=150 -->  \n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const block = editor!.dom.querySelector<HTMLElement>('.cm-live-block-image');
  expect(block?.querySelector('img')?.getAttribute('width')).toBe('150');
  expect(editor!.dom.textContent).not.toContain('width=150');
});

// research/live-zoom-cursor-fix.md 追加六 — container directives render live
// through the FULL reading pipeline (componentMap: registry containers +
// links + VaultImage + code blocks + tables), editable in place like the
// other block widgets.
it('renders a container directive through the reading pipeline', async () => {
  const doc = '# Review\n\n:::callout\n**注意** 内容\n:::\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const host = editor!.dom.querySelector<HTMLElement>('.cm-live-block-container');
  expect(host).not.toBeNull();
  const display = host!.querySelector<HTMLElement>('.cm-live-preview-display');
  expect(display!.classList.contains('md-preview')).toBe(true);
  // The registry's callout component renders with the inner markdown.
  expect(display!.querySelector('.docmd-callout')).not.toBeNull();
  expect(display!.querySelector('.docmd-callout-body strong')?.textContent).toBe('注意');
  // The directive source is replaced, not visible as text.
  expect(editor!.dom.textContent).not.toContain(':::callout');
});

it('keeps a selected container rendered and opens source from its action', async () => {
  const doc = '# Review\n\n:::callout\n内容\n:::\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, selection: { anchor: doc.indexOf('内容') }, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor!.dom.textContent).not.toContain(':::callout');

  await act(async () => {
    editor!.dom.querySelector<HTMLButtonElement>('.cm-live-block-container .cm-live-block-edit')!.click();
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).toBeNull();
  expect(editor!.dom.textContent).toContain(':::callout');

  await act(async () => { editor!.dispatch({ selection: { anchor: 0 } }); });
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
});

it('keeps an unclosed container in source while it is typed, then renders after leaving', async () => {
  // The authoring guard enters source on the keystroke that completes the
  // open fence, so no widget can materialize under the caret mid-sentence.
  const head = '# Review\n\n';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc: head, selection: { anchor: head.length }, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const typed = ':::callout';
  await act(async () => {
    editor!.dispatch({
      changes: { from: head.length, insert: typed },
      selection: { anchor: head.length + typed.length },
      userEvent: 'input',
    });
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).toBeNull();
  expect(editor!.dom.textContent).toContain(':::callout');

  await act(async () => {
    const end = editor!.state.doc.length;
    editor!.dispatch({
      changes: { from: end, insert: '\n内容' },
      selection: { anchor: end + 3 },
      userEvent: 'input',
    });
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).toBeNull();

  await act(async () => { editor!.dispatch({ selection: { anchor: 0 } }); });
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor!.dom.textContent).not.toContain(':::callout');
});

it('renders fenced code through its container while the container stays selected', async () => {
  const doc = '# Review\n\n:::callout\n\n```js\nconst timeout = 30;\n```\n\n:::\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // The container widget owns the range: no separate code widget, and the
  // reading pipeline renders the code block inside the container.
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-code')).toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-container .code-block-wrapper')).not.toBeNull();

  // A range selection across the container leaves the rendered surface alone.
  await act(async () => {
    editor!.dispatch({ selection: { anchor: doc.indexOf(':::callout'), head: doc.length } });
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-code')).toBeNull();

  // Opening the container's source edits raw Markdown; nested blocks do not
  // materialize as widgets inside the source slice.
  await act(async () => {
    editor!.dom.querySelector<HTMLButtonElement>('.cm-live-block-container .cm-live-block-edit')!.click();
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-code')).toBeNull();
  expect(editor!.dom.textContent).toContain('```js');

  await act(async () => { editor!.dispatch({ selection: { anchor: 0 } }); });
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
});

it('renders fenced code inside an EXTENDED (unclosed) container region, not a code widget', async () => {
  // 追加六 regression: an unclosed container runs to its parent's end, so
  // a fenced code block AFTER the would-be close line still belongs to the
  // extended container region — the code branch must skip it exactly like
  // a closed container's range (no overlapping block replaces).
  const doc = '# Review\n\n::::callout\n\n```js\nconst timeout = 30;\n```\n\n:::\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // The `:::` cannot close `::::callout`, so the container runs past it to
  // the document end and owns the fenced code: no separate code widget.
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-code')).toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-container .code-block-wrapper')).not.toBeNull();
  // The whole region renders through the container — the close-line text
  // never leaks as visible source.
  expect(editor!.dom.querySelector('.cm-live-block-container')?.textContent).not.toContain('::::callout');
});

it('keeps math rendered through its container while a selection crosses it', async () => {
  const doc = '# Review\n\n:::callout\n\n$$\nx^2\n$$\n\n:::\n\nKeep reading.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // The container widget owns the range: no separate math widget — an
  // overlapping block replace would corrupt the view — and the reading
  // pipeline renders the formula inside the container.
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-math')).toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-container mjx-container')).not.toBeNull();

  // Selection does not tear the container apart.
  await act(async () => {
    editor!.dispatch({ selection: { anchor: doc.indexOf(':::callout'), head: doc.length } });
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-math')).toBeNull();

  // Explicit source editing exposes the formula markup and suppresses nested
  // block widgets until the caret leaves.
  await act(async () => {
    editor!.dom.querySelector<HTMLButtonElement>('.cm-live-block-container .cm-live-block-edit')!.click();
  });
  expect(editor!.dom.querySelector('.cm-live-block-container')).toBeNull();
  expect(editor!.dom.querySelector('.cm-live-block-math')).toBeNull();
  expect(editor!.dom.textContent).toContain('$$');

  await act(async () => { editor!.dispatch({ selection: { anchor: 0 } }); });
  expect(editor!.dom.querySelector('.cm-live-block-container')).not.toBeNull();
});

it('keeps rendered blocks mounted and selected when a range crosses them', async () => {
  const doc = '# Review\n\nBefore.\n\n```js\nconst x = 1;\n```\n\n:::callout\n**注意**\n:::\n\nAfter.';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const code = editor!.dom.querySelector<HTMLElement>('.cm-live-block-code');
  const container = editor!.dom.querySelector<HTMLElement>('.cm-live-block-container');
  if (!code || !container) throw new Error('Rendered blocks did not mount');
  const codeBody = code.querySelector('.cm-live-preview-display');

  await act(async () => {
    editor!.dispatch({ selection: { anchor: 0, head: doc.length } });
  });

  // The same DOM nodes stay mounted — no source swap, no rerender — and the
  // inert selection veil marks both blocks as covered.
  expect(editor!.dom.querySelector('.cm-live-block-code')).toBe(code);
  expect(editor!.dom.querySelector('.cm-live-block-container')).toBe(container);
  expect(code.querySelector('.cm-live-preview-display')).toBe(codeBody);
  expect(code.classList.contains('cm-live-selected')).toBe(true);
  expect(container.classList.contains('cm-live-selected')).toBe(true);

  await act(async () => {
    editor!.dispatch({ selection: { anchor: 0 } });
  });
  expect(code.classList.contains('cm-live-selected')).toBe(false);
  expect(container.classList.contains('cm-live-selected')).toBe(false);
});

it('keeps a just-typed fenced block in source until the caret leaves', async () => {
  const head = 'Before.\n\n';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc: head,
      selection: { anchor: head.length },
      extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const typed = '```js\nconst x = 1;\n```';
  await act(async () => {
    editor!.dispatch({
      changes: { from: head.length, insert: typed },
      selection: { anchor: head.length + typed.length },
      userEvent: 'input',
    });
  });
  expect(editor!.dom.querySelector('.cm-live-block-code')).toBeNull();
  expect(editor!.dom.textContent).toContain('```js');

  await act(async () => { editor!.dispatch({ selection: { anchor: 0 } }); });
  expect(editor!.dom.querySelector('.cm-live-block-code')).not.toBeNull();
  expect(editor!.dom.textContent).not.toContain('```js');
});

// 12-05 — remark-alignment for container directives the old scanner
// dropped or mis-indented: unclosed containers RUN TO THE PARENT'S END
// (the reading view renders them; the live view must too), and in-list
// containers render with the container's list indentation stripped (the
// widget's recorded base) so remark-directive's 3-space window matches.
it('renders a container indented inside a list item (base stripping)', async () => {
  const doc = ['- item', '  :::callout', '  **内容**', '  :::'].join('\n');
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // The widget replaces the container range: no fence text visible, and the
  // registry's callout component rendered the (stripped) inner markdown.
  const host = editor!.dom.querySelector<HTMLElement>('.cm-live-block-container');
  expect(host).not.toBeNull();
  expect(host!.querySelector('.docmd-callout')).not.toBeNull();
  expect(host!.querySelector('.docmd-callout-body strong')?.textContent).toBe('内容');
  expect(editor!.dom.textContent).not.toContain(':::');
});

it('renders a 4-space indented container inside a nested list (remark case D)', async () => {
  const doc = ['# Review', '', '- item', '  - nested', '    :::callout', '    内容', '    :::'].join('\n');
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  const host = editor!.dom.querySelector<HTMLElement>('.cm-live-block-container');
  expect(host).not.toBeNull();
  expect(host!.querySelector('.docmd-callout')?.textContent).toContain('内容');
  expect(editor!.dom.textContent).not.toContain(':::');
});

it('renders an unclosed container to the document end (remark: run to the parent end)', async () => {
  const doc = '# Review\n\n::::a\nx\n:::\ny';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // remark ground truth: the `:::` cannot close `::::a` — the container
  // swallows `:::` and `y` and runs to the document end. The live view
  // renders the same block instead of showing source where the reading
  // view renders a container.
  const host = editor!.dom.querySelector<HTMLElement>('.cm-live-block-container');
  expect(host).not.toBeNull();
  // Unregistered name `a` renders through the pipeline's fallback (the
  // directive content still renders, fences never visible as source text).
  expect(editor!.dom.textContent).toContain('y');
  expect(editor!.dom.querySelector('.cm-live-block-container')?.textContent).not.toContain('::::a');
});

it('renders unclosed nested tabs through the outer container (remark case C)', async () => {
  const doc = '# Review\n\n' + [':::tabs', ':::tab{label="A"}', 'A content', ':::tab{label="B"}', 'B content', ':::'].join('\n');
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  // remark ground truth: only the innermost tab B closes; tabs and tab A
  // run to the parent end. The live view emits the SAME outermost range,
  // and remark renders the inner nesting inside the widget.
  const host = editor!.dom.querySelector<HTMLElement>('.cm-live-block-container');
  expect(host).not.toBeNull();
  expect(host!.querySelector('.docmd-tabs')).not.toBeNull();
  expect(host!.querySelector('.docmd-tab-btn')?.textContent).toContain('A');
  expect(editor!.dom.textContent).not.toContain(':::tabs');
});

// 12-05 — the container widget's write-back contract: the rendered source is
// the base-stripped slice (write-backs like applyImageSize index it), and
// the doc-level replacement restores the container's list indentation so
// the fences stay inside the enclosing list item.
describe('container indent strip/restore', () => {
  it('strips up to the base from every line and restores it exactly', () => {
    const source = ['  :::callout', '  x', '', '    deeper', '  :::'].join('\n');
    const stripped = stripContainerIndent(source, 2);
    expect(stripped).toBe([':::callout', 'x', '', '  deeper', ':::'].join('\n'));
    expect(restoreContainerIndent(stripped, 2)).toBe(source);
  });

  it('prefixes newly inserted lines so write-backs land inside the container', () => {
    const edited = [':::callout', 'x', '<!-- width=120 -->', ':::'].join('\n');
    expect(restoreContainerIndent(edited, 2)).toBe(['  :::callout', '  x', '  <!-- width=120 -->', '  :::'].join('\n'));
  });

  it('leaves blank lines empty on restore (no doc churn) and is a no-op at base 0', () => {
    expect(restoreContainerIndent([':::a', '', 'x'].join('\n'), 2)).toBe(['  :::a', '', '  x'].join('\n'));
    expect(stripContainerIndent('  :::a', 0)).toBe('  :::a');
    expect(restoreContainerIndent('  :::a', 0)).toBe('  :::a');
  });

  it('keeps whitespace-only lines byte-exact so write-backs never drift them', () => {
    // A whitespace-only line is blank either way for the parse, but the
    // strip/restore pair must be the identity on unedited lines: a
    // write-back (image resize, code run) re-dispatches the whole range,
    // and drifting the trailing spaces would rewrite unrelated doc bytes.
    const source = ['  :::callout', '  x', '   ', '\t', '  :::'].join('\n');
    const stripped = stripContainerIndent(source, 2);
    expect(stripped).toBe([':::callout', 'x', '   ', '\t', ':::'].join('\n'));
    expect(restoreContainerIndent(stripped, 2)).toBe(source);
  });
});

// 12-05 — a same-length renumber of the enclosing list marker (`- item` →
// `1. item`) keeps the container's from/to and source identical but moves
// the item's content column; the widget must rebuild (stale base would
// strip/restore the wrong indentation and the write-back could de-indent
// the fences out of the container).
it('rebuilds an in-list container when the item marker renumbers with the same length', async () => {
  const doc = '- item\n  :::callout\n  内容\n  :::';
  await act(async () => {
    editor = new EditorView({ parent: document.body, state: EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, markdownLiveBlocksExtension('review.md')],
    }) });
  });
  expect(editor!.dom.querySelector('.cm-live-block-container .docmd-callout')).not.toBeNull();
  // `-` → `1.`: same line length, so the container's range and source are
  // unchanged — only the recorded base moved (2 → 3).
  await act(async () => { editor!.dispatch({ changes: { from: 0, to: 1, insert: '1.' } }); });
  expect(editor!.dom.querySelector('.cm-live-block-container .docmd-callout')).not.toBeNull();
  // And the container survives a write-back-style round trip: dispatching a
  // fresh scan (selection change) keeps rendering through the new base.
  await act(async () => { editor!.dispatch({ selection: { anchor: 0 } }); });
  await act(async () => { editor!.dispatch({ selection: { anchor: 2 } }); });
  expect(editor!.dom.querySelector('.cm-live-block-container .docmd-callout')).not.toBeNull();
  expect(editor!.dom.textContent).not.toContain(':::');
});

// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { history, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { computeDiffHunks, inlineDiffExtension, setDiffHunks } from './InlineDiffExtension';
import { markdownLiveBlocksExtension } from './MarkdownLiveBlocksExtension';
import { commitMarkdownLiveTableCell, markdownLiveTableExtension } from './MarkdownLiveTableExtension';
import { markdownLiveSourceExtension, setMarkdownLiveSource } from './markdownLiveSource';

// markdownLiveBlocksExtension (the container widget) transitively imports
// VaultImage → ExcalidrawPreview, whose @excalidraw import breaks under
// jsdom — the standard mock every MarkdownPreview test installs.
vi.mock('@/components/file-types/excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));

const tableDoc = '| Endpoint | Timeout |\n| :--- | ---: |\n| GET /orders | **10 s** |';
const doc = `# Review\n\n${tableDoc}\n\nContinue here.`;
// research/live-zoom-cursor-fix.md 追加五 — <br> is the only GFM spelling of
// a line break inside a table cell.
const breaksDoc = '# Review\n\n| a | b |\n| --- | --- |\n| x<br>y | z |\n\nContinue here.';
let view: EditorView | undefined;

function openTable(source = doc, extraExtensions: Extension[] = []) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: source, extensions: [markdown({ base: markdownLanguage }), markdownLiveSourceExtension, history(), inlineDiffExtension, markdownLiveTableExtension, ...extraExtensions] }),
  });
  return view;
}

function editTimeout(editor: EditorView): HTMLTextAreaElement {
  editor.dom.querySelector<HTMLElement>('tbody td:nth-child(2)')?.click();
  const input = editor.dom.querySelector('tbody textarea');
  if (!(input instanceof HTMLTextAreaElement)) throw new Error('Timeout cell did not enter editing');
  return input;
}

function editBreaksCell(editor: EditorView): HTMLTextAreaElement {
  editor.dom.querySelector<HTMLElement>('tbody td')?.click();
  const area = editor.dom.querySelector('tbody textarea');
  if (!(area instanceof HTMLTextAreaElement)) throw new Error('Breaks cell did not open a textarea draft');
  return area;
}

function openFirstTableSource(editor: EditorView) {
  const editSource = editor.dom.querySelector<HTMLButtonElement>('.cm-live-table-menu-panel button:last-child');
  if (!editSource) throw new Error('Table source command did not mount');
  editSource.click();
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  // Drop any caretRangeFromPoint stub a test installed — jsdom has none
  // natively, and a leak would
  // flip the click tests below onto the stubbed path.
  if ('caretRangeFromPoint' in document) Reflect.deleteProperty(document, 'caretRangeFromPoint');
});

// research/live-zoom-cursor-fix.md 追加六 — a GFM table inside an active
// container renders through the container's reading pipeline (static
// .md-table-wrap, no live grid). Selection stays rendered; source editing
// keeps the whole container as one raw slice, including its nested table.
it('renders a table inside a container without layering a live grid over it', async () => {
  // One editor, one view: a live table OUTSIDE the container plus one
  // INSIDE it (openTable assigns the module-level view, so a second call
  // would leak the first editor's React root into document.body).
  const source = `# Review\n\n| Outside | Plain |\n| --- | --- |\n| a | b |\n\n:::callout\n\n${tableDoc}\n\n:::\n\nContinue here.`;
  const editor = await act(async () => openTable(source, [markdownLiveBlocksExtension('review.md')]));
  // Active container: the inner table renders through the container's
  // reading pipeline while the outside table keeps its live grid.
  expect(editor.dom.querySelector('.cm-live-block-container .md-table-wrap tbody strong')?.textContent).toBe('10 s');
  expect(editor.dom.querySelectorAll('.cm-live-table')).toHaveLength(1);

  await act(async () => {
    editor.dispatch({ selection: { anchor: source.indexOf(':::callout'), head: source.length } });
  });
  expect(editor.dom.querySelector('.cm-live-block-container')).not.toBeNull();
  expect(editor.dom.querySelectorAll('.cm-live-table')).toHaveLength(1);

  await act(async () => {
    editor.dom.querySelector<HTMLButtonElement>('.cm-live-block-container .cm-live-block-edit')!.click();
  });
  expect(editor.dom.querySelector('.cm-live-block-container')).toBeNull();
  expect(editor.dom.querySelectorAll('.cm-live-table')).toHaveLength(1);
  expect(editor.dom.textContent).toContain('| Endpoint | Timeout |');

  await act(async () => { editor.dispatch({ selection: { anchor: 0 } }); });
  expect(editor.dom.querySelector('.cm-live-block-container')).not.toBeNull();
});

// 追加六 regression: an unclosed container runs to its parent's end, so a
// table AFTER the would-be close line belongs to the EXTENDED container
// region — the table extension must skip it exactly like a closed
// container's range (no live grid over the container widget).
it('skips the live grid for tables inside an extended (unclosed) container region', async () => {
  // `:::` cannot close `::::callout`, so the container runs to the document
  // end and swallows BOTH tables: no live grid anywhere, both render
  // statically through the container's reading pipeline.
  const source = `# Review\n\n::::callout\n\n${tableDoc}\n:::\n\n${tableDoc}\n\nContinue here.`;
  const editor = await act(async () => openTable(source, [markdownLiveBlocksExtension('review.md')]));
  expect(editor.dom.querySelectorAll('.cm-live-table')).toHaveLength(0);
  expect(editor.dom.querySelectorAll('.cm-live-block-container .md-table-wrap')).toHaveLength(2);
  expect(editor.dom.querySelectorAll('.cm-live-block-container .md-table-wrap tbody strong')).toHaveLength(2);
});

// PRD §13.2 — the draft input carries a stable class so WorkArea-level Esc
// guards can detect an in-flight cell draft (Esc cancels the draft instead
// of exiting the live fullscreen editor).
it('gives the cell draft input a stable guard class', () => {
  const editor = openTable();
  const input = editTimeout(editor);
  expect(input.classList.contains('cm-live-table-draft-input')).toBe(true);
  // And it is gone again once the draft finishes (Escape cancels — the
  // draft input owns its own keydown handler).
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(editor.dom.querySelector('.cm-live-table-draft-input')).toBeNull();
});

it('consumes the cell mousedown so the browser and CodeMirror do not move the view or selection', () => {
  const editor = openTable();
  const cell = editor.dom.querySelector<HTMLElement>('tbody td')!;
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  cell.dispatchEvent(down);
  // defaultPrevented is what makes CodeMirror's bubble-phase mousedown
  // handler ignore the event (eventBelongsToEditor), while native focus and
  // focus-scroll never happen before the draft textarea takes over.
  expect(down.defaultPrevented).toBe(true);

  cell.click();
  const input = editor.dom.querySelector<HTMLTextAreaElement>('tbody textarea');
  if (!input) throw new Error('Cell draft did not open');
  const downInInput = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  input.dispatchEvent(downInInput);
  // An open draft keeps native caret placement/selection behavior.
  expect(downInInput.defaultPrevented).toBe(false);
});

it('renders the grid and commits only the edited cell as one undo step', () => {
  const editor = openTable();
  expect(editor.dom.querySelector('.md-table-wrap tbody strong')?.textContent).toBe('10 s');
  const input = editTimeout(editor);
  input.value = '**30 s**';
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc.replace('10 s', '30 s'));
  expect(editor.dom.querySelector('tbody strong')?.textContent).toBe('30 s');
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
});

it('soft-wraps ordinary cell drafts and commits them on Enter', () => {
  const editor = openTable();
  const area = editTimeout(editor);
  expect(area.wrap).toBe('soft');

  const value = '这是一段需要随列宽折行的较长表格内容。'.repeat(10);
  area.value = value;
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  area.dispatchEvent(enter);

  expect(enter.defaultPrevented).toBe(true);
  expect(editor.dom.querySelector('tbody textarea')).toBeNull();
  expect(editor.state.doc.toString()).toBe(doc.replace('**10 s**', value));
});

it('keeps table width hints stable during a draft and updates them on commit', () => {
  const editor = openTable();
  const grid = editor.dom.querySelector('table')!;
  const size = () => grid.tHead?.rows[0].cells[1].style.getPropertyValue('--md-col');
  const initial = size();
  expect(initial).toBeTruthy();
  const area = editTimeout(editor);
  area.value = '保留本地和远程版本，确认合并后再同步到其他设备。';
  expect(size()).toBe(initial);
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(size()).not.toBe(initial);
  editTimeout(editor).value = '1 s';
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(size()).toBe(initial);
});

it('toggles live table width independently of focus view and source editing', () => {
  const editor = openTable();
  const host = editor.dom.querySelector('.cm-live-table')!;
  const width = host.querySelector<HTMLButtonElement>('.md-table-width')!;
  expect(host.hasAttribute('data-wide')).toBe(false);
  width.click();
  expect(host.hasAttribute('data-wide')).toBe(true);
  expect(width.getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.md-code-focus-overlay')).toBeNull();
  width.click();
  expect(host.hasAttribute('data-wide')).toBe(false);
  expect(width.getAttribute('aria-pressed')).toBe('false');
  expect(editor.state.doc.toString()).toBe(doc);
});

it('focuses a committed live table without cloning cell editors and returns on Escape', async () => {
  const editor = openTable();
  editTimeout(editor).value = '15 s';
  const expand = editor.dom.querySelector<HTMLButtonElement>('.cm-live-table-expand')!;
  await act(async () => expand.click());
  const frame = document.querySelector('.md-focus-table-body .md-table-wrap')!;
  expect(frame.querySelector('tbody td:last-child')?.textContent).toBe('15 s');
  expect(frame.querySelector('textarea, td[tabindex]')).toBeNull();
  expect(document.activeElement).toBe(frame);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(document.querySelector('.md-code-focus-overlay')).toBeNull();
  expect(editor.state.doc.toString()).toBe(doc.replace('**10 s**', '15 s'));
});

it('uses reading alignment for unaligned CJK descriptions and preserves explicit alignment', () => {
  const text = '组织需求拆解调用，按确认计划分派任务，监测状态并生成提醒。';
  const editor = openTable([
    '# Review', '', '| 描述 | 备注 |', '| --- | ---: |', `| ${text} | ${text} |`,
  ].join('\n'));
  const cells = Array.from(editor.dom.querySelectorAll<HTMLTableCellElement>('.md-table-wrap td'));
  expect(cells.map((cell) => cell.hasAttribute('data-justify-cjk'))).toEqual([true, false]);
  expect(cells[1].style.textAlign).toBe('right');
});

it('fills an empty cell without rewriting an adjacent escaped pipe or link', () => {
  const source = [
    '# Review', '', '| Endpoint | Timeout | Notes |', '| :--- | ---: | :---: |',
    String.raw`| GET /orders |  | [a\|b](https://example.com) |`, '', 'Continue here.',
  ].join('\n');
  const editor = openTable(source);
  editTimeout(editor).value = '10 | 20';
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(source.replace('|  |', String.raw`| 10 \| 20 |`));
  expect(editor.dom.querySelector('tbody td:nth-child(2)')?.textContent).toBe('10 | 20');
});

it('renders a short GFM row whose only cell has no pipes', () => {
  const source = '# Review\n\n| Endpoint | Timeout |\n| --- | ---: |\nGET /orders\n\nEnd';
  const editor = openTable(source);
  expect(Array.from(editor.dom.querySelectorAll('tbody td'), cell => cell.textContent)).toEqual(['GET /orders', '']);
  editTimeout(editor).value = '30 s';
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(source.replace('GET /orders', 'GET /orders | 30 s |'));
});

it('recognizes snake_case fields without treating underscores across separators as emphasis', () => {
  const source = '# Review\n\n| Path | Time |\n| --- | --- |\n| get_user | response_time |';
  const editor = openTable(source);
  expect(Array.from(editor.dom.querySelectorAll('tbody td'), cell => cell.textContent)).toEqual(['get_user', 'response_time']);
  editTimeout(editor).value = 'timeout_ms';
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(source.replace('response_time', 'timeout_ms'));
});

it('renders and edits an indented GFM table inside a list item', () => {
  const source = [
    '## Network settings', '', '- `BaseUrl`: choose the host for the environment.', '',
    '  | Network   | BaseUrl                            | Description       |',
    '  | --------- | ---------------------------------- | ----------------- |',
    '  | Test      | `https://test.example.invalid/api` | Testing gateway   |',
    '  | Production | `https://prod.example.invalid/api` | Production gateway |',
    '', 'Continue here.',
  ].join('\n');
  const editor = openTable(source);
  expect(editor.dom.querySelector('.cm-live-table th')?.textContent).toBe('Network');
  expect(editor.dom.querySelector('.cm-live-table tbody code')?.textContent).toBe('https://test.example.invalid/api');

  editTimeout(editor).value = '`https://new.example.invalid/api`';
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(source.replace('test.example.invalid', 'new.example.invalid'));

  editor.dom.querySelector<HTMLElement>('tbody td')?.focus();
  editor.dom.querySelector('details')?.querySelectorAll('button')[1]?.click();
  expect(editor.dom.querySelectorAll('.cm-live-table tbody tr')).toHaveLength(3);
  expect(editor.state.doc.toString()).toContain('\n  |  |  |  |\n');
});

it('keeps a list marker on the header when a row is inserted', () => {
  const source = '- | Endpoint | Timeout |\n  | -------- | ------- |\n  | GET | 10 s |\n\nEnd';
  const editor = openTable(source);
  expect(editor.dom.querySelector('.cm-live-table-list-marker')?.textContent).toBe('•');
  editor.dom.querySelector<HTMLElement>('tbody td')?.focus();
  editor.dom.querySelector('details')?.querySelectorAll('button')[1]?.click();
  expect(editor.dom.querySelectorAll('.cm-live-table tbody tr')).toHaveLength(2);
  expect(editor.state.doc.toString()).toMatch(/^- \| Endpoint \| Timeout \|\n  \|[^\n]+\n  \| GET \| 10 s \|\n  \|  \|  \|/);
});

it('renders the formatted cells of a table nested two list levels deep', () => {
  const source = [
    '- Outer', '  - Inner', '',
    '    | Endpoint  | Timeout |',
    '    | --------- | ------- |',
    '    | `GET`     | **10 s** |',
  ].join('\n');
  const editor = openTable(source);
  const grid = editor.dom.querySelector<HTMLElement>('.cm-live-table');
  expect(grid?.style.getPropertyValue('--cm-live-table-list-depth')).toBe('2');
  expect(grid?.querySelector('tbody code')?.textContent).toBe('GET');
  expect(grid?.querySelector('tbody strong')?.textContent).toBe('10 s');
});

it('keeps a selected table mounted and opens source only on an explicit reveal', () => {
  const editor = openTable();
  const anchor = doc.indexOf('10 s');
  editor.dispatch({ selection: { anchor } });
  expect(editor.dom.querySelector('.cm-live-table')).not.toBeNull();
  expect(editor.state.selection.main.head).toBe(doc.indexOf('| Endpoint') - 1);

  // A range selection crossing the grid leaves it rendered in place.
  editor.dispatch({ selection: { anchor, head: anchor + 4 } });
  const selectedGrid = editor.dom.querySelector('.cm-live-table');
  expect(selectedGrid).not.toBeNull();
  expect(selectedGrid?.classList.contains('cm-live-selected')).toBe(true);

  // Find-style navigation reveals the table source explicitly.
  const tableFrom = doc.indexOf('| Endpoint');
  const tableTo = tableFrom + tableDoc.length;
  editor.dispatch({ effects: setMarkdownLiveSource.of({ from: tableFrom, to: tableTo, kind: 'table' }) });
  expect(editor.dom.querySelector('.cm-live-table')).toBeNull();
  expect(editor.dom.querySelector('.cm-live-table-source-actions')).not.toBeNull();
  expect(editor.dom.textContent).toContain('| Endpoint | Timeout |');

  editor.dispatch({ selection: { anchor: 0 } });
  expect(editor.dom.querySelector('.cm-live-table')).not.toBeNull();
});

it('keeps a just-typed table in source until the caret leaves', () => {
  const head = '# Review\n\n';
  const editor = openTable(head);
  editor.dispatch({ selection: { anchor: head.length } });
  editor.dispatch({
    changes: { from: head.length, insert: tableDoc },
    selection: { anchor: head.length + tableDoc.length },
    userEvent: 'input',
  });
  expect(editor.dom.querySelector('.cm-live-table')).toBeNull();
  expect(editor.dom.textContent).toContain('| Endpoint | Timeout |');

  editor.dispatch({ selection: { anchor: 0 } });
  expect(editor.dom.querySelector('.cm-live-table tbody strong')?.textContent).toBe('10 s');
});

it('restores the grid after moving from the last source row onto a new blank line', () => {
  const editor = openTable(tableDoc);
  openFirstTableSource(editor);
  expect(editor.dom.querySelector('.cm-live-table')).toBeNull();

  editor.dispatch({ changes: { from: tableDoc.length, insert: '\n' }, selection: { anchor: tableDoc.length + 1 } });

  expect(editor.dom.querySelector('.cm-live-table tbody strong')?.textContent).toBe('10 s');
  expect(editor.state.doc.toString()).toBe(`${tableDoc}\n`);
});

it('returns from source to the same grid when the table fills the document', () => {
  const editor = openTable(tableDoc);
  openFirstTableSource(editor);
  const from = tableDoc.indexOf('10 s');
  editor.dispatch({ changes: { from, to: from + 4, insert: '30 s' }, selection: { anchor: from + 4 } });

  const preview = editor.dom.querySelector<HTMLButtonElement>('.cm-live-table-source-actions button');
  if (!preview) throw new Error('Table preview command did not mount');
  preview.click();

  expect(editor.dom.querySelector('.cm-live-table tbody strong')?.textContent).toBe('30 s');
  expect(editor.dom.querySelector('.cm-live-table-source-actions')).toBeNull();
  expect(editor.state.doc.toString()).toBe(tableDoc.replace('10 s', '30 s'));
});

it('restores the source-edited grid when entering a cell in another table', () => {
  const editor = openTable(`${doc}\n\n${tableDoc}`);
  openFirstTableSource(editor);
  expect(editor.dom.querySelectorAll('.cm-live-table')).toHaveLength(1);

  const draft = editTimeout(editor);

  expect(editor.dom.querySelectorAll('.cm-live-table')).toHaveLength(2);
  expect(document.activeElement).toBe(draft);
});

it('renders a wide GFM row at the header width and keeps extra source fields', () => {
  const source = '# Review\n\n| Endpoint | Timeout |\n| --- | ---: |\n| GET /orders | 10 s | Extra field |\n\nEnd';
  const editor = openTable(source);
  expect(Array.from(editor.dom.querySelectorAll('tbody td'), cell => cell.textContent)).toEqual(['GET /orders', '10 s']);
  editTimeout(editor).value = '30 s';
  expect(commitMarkdownLiveTableCell(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(source.replace('10 s', '30 s'));
  editor.dom.querySelector<HTMLTableCellElement>('tbody td:nth-child(2)')?.focus();
  editor.dom.querySelector<HTMLDetailsElement>('details')?.querySelectorAll('button')[4]?.click();
  expect(editor.dom.querySelectorAll('tbody td')).toHaveLength(3);
  expect(editor.state.doc.toString()).toContain('| GET /orders | 30 s |  | Extra field |');
});

it('keeps the current cell draft when the same source is externally changed', () => {
  const editor = openTable();
  editTimeout(editor).value = 'my draft';
  const from = doc.indexOf('10 s');
  editor.dispatch({ changes: { from, to: from + 4, insert: '20 s' } });
  expect(commitMarkdownLiveTableCell(editor)).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc.replace('10 s', '20 s'));
  expect(editor.dom.querySelector<HTMLTextAreaElement>('tbody textarea')?.value).toBe('my draft');
});

it('shows inline table diffs in source and preserves an unfinished cell draft', async () => {
  const editor = openTable();
  editTimeout(editor).value = 'draft timeout';
  const nextDoc = doc.replace('10 s', '20 s');
  const { hunks, mergedContent } = computeDiffHunks(doc, nextDoc);
  editor.dispatch({
    changes: { from: 0, to: editor.state.doc.length, insert: mergedContent },
    effects: setDiffHunks.of(hunks),
  });
  await Promise.resolve();

  expect(editor.dom.querySelector('.cm-live-table')).toBeNull();
  expect(editor.dom.querySelectorAll('.cm-diff-widget')).toHaveLength(2);
  const recovery = editor.dom.querySelector<HTMLInputElement>('.cm-live-table-conflict input');
  expect(recovery?.readOnly).toBe(true);
  expect(recovery?.value).toBe('draft timeout');
  expect(commitMarkdownLiveTableCell(editor)).toBe(false);
  expect(editor.state.doc.toString()).toBe(mergedContent);

  for (const hunkClass of ['.cm-diff-deleted', '.cm-diff-added']) {
    editor.dom.querySelector(`${hunkClass} .cm-diff-accept`)?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  }
  expect(editor.state.doc.toString()).toBe(nextDoc);
  expect(editor.dom.querySelector('.cm-diff-widget')).toBeNull();
  expect(editor.dom.querySelector('tbody strong')?.textContent).toBe('20 s');
  expect(recovery?.isConnected).toBe(true);
});

it('inserts a row after the selected row and preserves alignment', () => {
  const editor = openTable();
  const row = editor.dom.querySelector<HTMLElement>('tbody td');
  row?.focus();
  const menu = editor.dom.querySelector('details');
  if (!menu) throw new Error('Table commands did not mount');
  expect(menu.querySelector('summary')?.getAttribute('aria-label')).toBeTruthy();
  const insertBelow = menu.querySelectorAll('button')[1];
  insertBelow.click();
  expect(editor.dom.querySelectorAll('tbody tr')).toHaveLength(2);
  expect(editor.state.doc.toString()).toContain(':---');
  expect(editor.state.doc.toString()).toContain('---:');
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
});

it.each([
  { direction: 'above', command: 0, row: 1, column: 1 },
  { direction: 'below', command: 1, row: 2, column: 1 },
  { direction: 'left', command: 3, row: 1, column: 1 },
  { direction: 'right', command: 4, row: 1, column: 2 },
])('focuses the new cell when inserting $direction of the current cell', ({ command, row, column }) => {
  const editor = openTable(`${doc}\n\n${tableDoc}`);
  editTimeout(editor).value = '**30 s**';
  const menu = editor.dom.querySelector('.cm-live-table-menu-panel');
  const insert = menu?.querySelectorAll('button')[command];
  if (!insert) throw new Error('Table insertion command did not mount');
  insert.click();

  const cell = editor.dom.querySelector('table')?.rows[row]?.cells[column];
  const draft = cell?.querySelector('textarea');
  expect(draft).toBeInstanceOf(HTMLTextAreaElement);
  expect(draft).toBe(document.activeElement);
  if (!draft) throw new Error('Inserted cell did not enter editing');
  expect(draft.value).toBe('');
  expect(draft.selectionStart).toBe(0);

  draft.value = 'New cell';
  draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(cell?.textContent).toBe('New cell');
  expect(editor.dom.querySelector('table tbody strong')?.textContent).toBe('30 s');
  expect(editor.state.doc.toString().endsWith(tableDoc)).toBe(true);
});

// research/live-zoom-cursor-fix.md 追加三 — native <details> has no
// outside-click dismissal, so TableDom registers a capture-phase
// document pointerdown listener: a press outside both the menu and the
// table body closes the dropdown; a press on a cell must NOT close it
// here (the contextmenu path re-opens the menu, begin() closes on click).
it('closes the row/col menu on pointerdown outside the table', () => {
  const editor = openTable();
  const menu = editor.dom.querySelector('details');
  if (!menu) throw new Error('Table commands did not mount');
  menu.open = true;
  editor.dom.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(menu.open).toBe(false);
  // pointerdown inside the table (a cell) must NOT close it here —
  // the contextmenu path re-opens, begin() closes on click.
  menu.open = true;
  editor.dom.querySelector('tbody td')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(menu.open).toBe(true);
});

it('places the open menu outside the scroller and returns focus after closing', () => {
  const editor = openTable();
  const menu = editor.dom.querySelector('details');
  const summary = menu?.querySelector('summary');
  const panel = menu?.querySelector('.cm-live-table-menu-panel');
  if (!menu || !summary || !panel) throw new Error('Table commands did not mount');

  menu.open = true;
  menu.dispatchEvent(new Event('toggle'));
  expect(panel.parentElement).toBe(editor.dom);
  expect(editor.scrollDOM.contains(panel)).toBe(false);
  panel.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(menu.open).toBe(true);

  summary.focus();
  summary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  const first = panel.querySelector<HTMLButtonElement>('button:not(:disabled)');
  expect(document.activeElement).toBe(first);
  first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  expect(document.activeElement).toBe(summary);
  summary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(menu.open).toBe(false);
  expect(panel.parentElement).toBe(menu);
  expect(document.activeElement).toBe(summary);

  menu.open = true;
  menu.dispatchEvent(new Event('toggle'));
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: 'No table' } });
  expect(panel.isConnected).toBe(false);
});

// research/live-zoom-cursor-fix.md 追加四 — clicking a cell must never
// select-all its content: the first keystroke would replace the whole
// cell. jsdom has no caretRangeFromPoint, so the click falls back to a
// COLLAPSED caret at the end of the text — the opposite of a select-all
// (a synthetic .click() carries clientX/Y 0, which the contains check in
// cellCaretOffset would reject anyway).
it('places a collapsed caret at the end of the cell when a click cannot be resolved', () => {
  const editor = openTable();
  const input = editTimeout(editor);
  expect(input.value.length).toBeGreaterThan(1);
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(input.selectionEnd);
  expect(input.selectionStart).toBe(input.value.length);
});

// Same research section — with caretRangeFromPoint available (the real
// WebKit/Chromium path), the caret lands exactly at the resolved offset.
it('places the caret at the offset caretRangeFromPoint resolves for the click', () => {
  const editor = openTable();
  const cell = editor.dom.querySelector<HTMLTableCellElement>('tbody td:nth-child(2)');
  if (!cell) throw new Error('Timeout cell did not render');
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode();
  if (!textNode?.nodeValue) throw new Error('Timeout cell rendered no text');
  const k = Math.floor(textNode.nodeValue.length / 2);
  Object.defineProperty(document, 'caretRangeFromPoint', {
    configurable: true,
    value: () => ({ startContainer: textNode, startOffset: k }),
  });
  cell.click();
  const input = editor.dom.querySelector('tbody textarea');
  if (!(input instanceof HTMLTextAreaElement)) throw new Error('Timeout cell did not enter editing');
  expect(input.selectionStart).toBe(k);
  expect(input.selectionEnd).toBe(k);
});

// Same research section — keyboard activation (Enter/Space/F2 on the
// cell) keeps the spreadsheet "type to replace" select-all; only the
// mouse path must not select-all. The keydown guard requires the event
// target to be the cell itself.
it('still selects the whole cell when it is activated by keyboard', () => {
  const editor = openTable();
  const cell = editor.dom.querySelector<HTMLElement>('tbody td:nth-child(2)');
  if (!cell) throw new Error('Timeout cell did not render');
  cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const input = editor.dom.querySelector('tbody textarea');
  if (!(input instanceof HTMLTextAreaElement)) throw new Error('Timeout cell did not enter editing');
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(input.value.length);
});

// research/live-zoom-cursor-fix.md 追加五 — a cell's <br> line breaks used to
// vanish from the live grid (no allowDangerousHtml → no rehypeRaw) and the
// edit draft showed the literal tag text. The grid now renders real br
// elements and such cells edit as multi-line textareas that commit back as
// <br> (a raw \n would split the table row).
it('renders a <br> inside a cell as a real line break in the live grid', () => {
  const editor = openTable(breaksDoc);
  const cell = editor.dom.querySelector('tbody td');
  expect(cell?.querySelectorAll('br')).toHaveLength(1);
  expect(cell?.textContent).toBe('xy');
});

// Same research section — enabling allowDangerousHtml is safe ONLY because
// the DOMPurify allow-list stays the gate (unchanged, applied AFTER raw HTML
// is enabled): script elements AND their text, event-handler attributes,
// and unknown tags must be stripped while br survives. Pin the gate so a
// future allow-list edit cannot silently open the grid to raw HTML.
it('strips dangerous raw HTML from the grid while keeping br', () => {
  const source = [
    '# Review', '', '| safe | danger |', '| --- | --- |',
    '| a<br>b | <script>alert(1)</script><span onpointerdown="alert(2)">c</span><img src=x onerror=alert(3)><br>d |',
    '', 'End',
  ].join('\n');
  const editor = openTable(source);
  const cells = Array.from(editor.dom.querySelectorAll<HTMLTableCellElement>('tbody td'));
  expect(cells).toHaveLength(2);
  expect(cells[0].querySelectorAll('br')).toHaveLength(1);
  const danger = cells[1];
  expect(danger.querySelectorAll('br')).toHaveLength(1);
  expect(danger.querySelector('script')).toBeNull();
  expect(danger.querySelector('img')).toBeNull();
  expect(danger.querySelector('span')?.getAttribute('onpointerdown')).toBeNull();
  expect(danger.textContent).not.toContain('alert');
  expect(danger.textContent).toContain('cd');
});

it('edits a <br> cell as a multi-line textarea draft with the decoded value', () => {
  const editor = openTable(breaksDoc);
  const area = editBreaksCell(editor);
  expect(area.value).toBe('x\ny');
  expect(area.classList.contains('cm-live-table-draft-input')).toBe(true);
  expect(document.activeElement).toBe(area);
});

it('preserves an attribute <br> variant verbatim in the draft and after blur', () => {
  const source = '# Review\n\n| a | b |\n| --- | --- |\n| x<br class="k">y | z |\n\nEnd';
  const editor = openTable(source);
  const area = editBreaksCell(editor);
  expect(area.value).toBe('x<br class="k">y');
  area.dispatchEvent(new Event('blur'));
  expect(editor.state.doc.toString()).toBe(source);
  expect(editor.dom.querySelector('tbody textarea')).toBeNull();
});

it('does not commit an untouched multi-line draft on blur', () => {
  // The <br/> variant makes a spurious "normalization" commit observable:
  // it would rewrite the source to <br>. Counting doc-changing dispatches
  // pins that NO transaction is issued at all.
  const source = '# Review\n\n| a | b |\n| --- | --- |\n| x<br/>y | z |\n\nEnd';
  let docChanges = 0;
  const editor = openTable(source, [EditorView.updateListener.of((update) => {
    if (update.docChanged) docChanges++;
  })]);
  const area = editBreaksCell(editor);
  expect(area.value).toBe('x\ny');
  area.dispatchEvent(new Event('blur'));
  expect(docChanges).toBe(0);
  expect(editor.state.doc.toString()).toBe(source);
  // The rendered cell is restored, not left in the draft state.
  expect(editor.dom.querySelector('tbody td')?.querySelectorAll('br')).toHaveLength(1);
  expect(editor.dom.querySelector('tbody textarea')).toBeNull();
});

it('commits textarea edits back to the source as <br>', () => {
  const editor = openTable(breaksDoc);
  const area = editBreaksCell(editor);
  area.value = 'x\ny\nz';
  area.dispatchEvent(new Event('blur'));
  expect(editor.state.doc.toString()).toContain('| x<br>y<br>z | z |');
  expect(editor.dom.querySelectorAll('tbody td br')).toHaveLength(2);
  expect(editor.dom.querySelector('tbody textarea')).toBeNull();
});

it('lets Enter type a newline in a draft with an explicit <br>', () => {
  const editor = openTable(breaksDoc);
  const area = editBreaksCell(editor);
  // A BUBBLING event is required to pin the ordering contract: the early
  // return must sit AFTER stopPropagation() — otherwise Enter escapes to
  // CM's keymap and inserts a doc newline outside the table.
  let reachedEditorRoot = false;
  editor.dom.addEventListener('keydown', () => { reachedEditorRoot = true; });
  const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
  area.dispatchEvent(event);
  // stopPropagation still shields CM's keymap, but the key itself must
  // reach the textarea so it can insert the newline.
  expect(reachedEditorRoot).toBe(false);
  expect(event.defaultPrevented).toBe(false);
  expect(editor.dom.querySelector('tbody textarea')).toBe(area);
  expect(editor.state.doc.toString()).toBe(breaksDoc);
});

it('commits a textarea draft on Tab and opens the next cell draft', () => {
  const editor = openTable(breaksDoc);
  const area = editBreaksCell(editor);
  area.value = 'x\ny\nz';
  area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
  expect(editor.state.doc.toString()).toContain('| x<br>y<br>z | z |');
  const next = editor.dom.querySelector('tbody textarea');
  expect(next).toBeInstanceOf(HTMLTextAreaElement);
  expect(next?.value).toBe('z');
});

it('counts the <br> as one character when resolving the click caret', () => {
  const editor = openTable(breaksDoc);
  const cell = editor.dom.querySelector<HTMLTableCellElement>('tbody td');
  if (!cell) throw new Error('Breaks cell did not render');
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  walker.nextNode(); // first line 'x'
  const textNode = walker.nextNode(); // second line 'y'
  if (!textNode?.nodeValue) throw new Error('Breaks cell rendered no second line');
  const k = Math.min(1, textNode.nodeValue.length);
  Object.defineProperty(document, 'caretRangeFromPoint', {
    configurable: true,
    value: () => ({ startContainer: textNode, startOffset: k }),
  });
  cell.click();
  const area = editor.dom.querySelector('tbody textarea');
  if (!(area instanceof HTMLTextAreaElement)) throw new Error('Breaks cell did not open a textarea draft');
  // 'x' (1) + the br element (1) + k characters into 'y'.
  expect(area.selectionStart).toBe(1 + 1 + k);
  expect(area.selectionEnd).toBe(1 + 1 + k);
});

// Live-editing bug report — a row whose cells are ALL empty rendered far
// shorter than single-line text rows: the render pipeline emits a bare
// <td></td> with no child nodes, updateCell copies those zero children into
// the live grid td, and a cell with no line box collapses to padding-only
// height. The fix is the `:empty::after` one-line reserve in the shared
// .md-table-wrap rules of markdown-preview.css (reading view, live grid, and
// table focus body all share it): a plain `height: 1lh` floor is defeated by
// the app's global `* { box-sizing: border-box }` (border-box folds the cell
// padding into the floor — measured in the app's WKWebView: text row 42px,
// height:1lh empty row 24px, ::after reserve empty row 42px). jsdom has no
// layout engine, so the regression pins both halves: the DOM hooks the
// reserve relies on (the empty row's td elements really exist in the grid
// and match :empty) and the stylesheet source carrying the reserve rule.
it('renders an all-empty row with full-height cells', () => {
  const source = '# Review\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n|  |  |\n| 3 | 4 |';
  const editor = openTable(source);
  const rows = Array.from(editor.dom.querySelectorAll<HTMLTableRowElement>('.md-table-wrap tbody tr'));
  expect(rows).toHaveLength(3);
  const emptyRow = rows[1];
  if (!emptyRow) throw new Error('Empty table row did not render');
  const cells = Array.from(emptyRow.querySelectorAll('td'));
  expect(cells).toHaveLength(2);
  expect(cells.every((cell) => cell.textContent === '' && cell.childElementCount === 0)).toBe(true);

  // The stylesheet half — source-level because jsdom cannot measure layout.
  // Resolve the stylesheet from this test file (NOT `new URL(..., import.meta
  // .url)`: jsdom swaps the global URL for its own, whose relative resolution
  // lands on document.baseURI instead of the file base). The first regex
  // anchors on the shared th/td block via its padding + line-height
  // declarations and asserts it carries NO height declaration (the
  // `height: 1lh` floor was the border-box-defeated first attempt); the
  // second regex pins the :empty::after one-line reserve that actually
  // holds the row height.
  const stylesheet = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../styles/markdown-preview.css'),
    'utf8',
  );
  const sharedCellRule = stylesheet.match(
    /:is\(\.md-preview, \.cm-markdown-live, \.md-code-focus-body\) \.md-table-wrap td \{[^}]*line-height:\s*1\.6;[^}]*\}/,
  );
  if (!sharedCellRule) throw new Error('Shared .md-table-wrap th/td block not found in markdown-preview.css');
  expect(sharedCellRule[0]).not.toMatch(/(?:^|;)\s*height:\s*1lh;/);
  expect(stylesheet).toMatch(
    /:is\(\.md-preview, \.cm-markdown-live, \.md-code-focus-body\) \.md-table-wrap td:empty::after\s*\{[^}]*content:\s*'';[^}]*display:\s*block;[^}]*height:\s*1lh;/,
  );
});

import { isolateHistory, redo, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, showPanel, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { FoldHorizontal, Maximize2, UnfoldHorizontal } from 'lucide-react';
import { TableFocusView } from '@/components/file-types/markdown/TableFocusWrap';
import { applyTableLayout, observeTableFrame } from '@/components/file-types/markdown/tableLayout';
import DOMPurify from 'dompurify';
import remarkGfm from 'remark-gfm';
import { rehypeProseAlignment } from '@/components/file-types/markdown/rehypeProseAlignment';
import i18n from '@/i18n';
import { renderMarkdownToHtml } from '@/services/markdown/renderMarkdown';
import { isInlineDiffActive } from './InlineDiffExtension';
import { activeContainerBlocks } from './markdownLiveContainers';
import {
  currentMarkdownLiveSource,
  sameMarkdownLiveSource,
  selectionCoversRange,
  setMarkdownLiveSource,
} from './markdownLiveSource';
import {
  markdownLiveTableCellChange,
  markdownLiveTableStructureChange,
  readMarkdownLiveTable,
  type LiveTableAction,
  type LiveTablePosition,
  type MarkdownLiveTable,
} from './markdownLiveTableModel';

// Only static Lucide SVGs enter the widget. Never interpolate document text.
const widenIcon = renderToStaticMarkup(createElement(UnfoldHorizontal, { size: 15 }));
const restoreIcon = renderToStaticMarkup(createElement(FoldHorizontal, { size: 15 }));
const focusIcon = renderToStaticMarkup(createElement(Maximize2, { size: 13 }));

const recoverTableDraft = StateEffect.define<boolean>();

interface CellDraft {
  owner: TableDom;
  doc: Text;
  table: MarkdownLiveTable;
  position: LiveTablePosition;
  cell: HTMLTableCellElement;
  previousContent: Node[];
  input: HTMLTextAreaElement;
  hasExplicitBreaks: boolean;
  resizeObserver?: ResizeObserver;
  composing: boolean;
  conflicted: boolean;
}

const drafts = new WeakMap<EditorView, CellDraft>();
const widgets = new WeakMap<HTMLElement, TableDom>();

function label(key: string, position?: LiveTablePosition): string {
  return i18n.t(`editor:${key}`, position ? { row: position.row + 1, column: position.column + 1 } : undefined);
}

function button(text: string, action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  element.addEventListener('click', action);
  return element;
}

function isCurrent(view: EditorView, table: MarkdownLiveTable): boolean {
  return table.to <= view.state.doc.length && view.state.doc.sliceString(table.from, table.to) === table.source;
}

const actions = [
  ['insertAbove', 'table.rowMenu.insertAbove'],
  ['insertBelow', 'table.rowMenu.insertBelow'],
  ['deleteRow', 'table.rowMenu.delete'],
  ['insertLeft', 'table.colMenu.insertLeft'],
  ['insertRight', 'table.colMenu.insertRight'],
  ['deleteColumn', 'table.colMenu.delete'],
] as const;

function renderLiveTable(table: MarkdownLiveTable) {
  const html = renderMarkdownToHtml(table.markdown, {
    remarkExtensions: [remarkGfm],
    rehypeExtensions: [rehypeProseAlignment],
    // research/live-zoom-cursor-fix.md 追加五 — a cell's <br> is the only
    // GFM way to express a line break, and the reading pipeline renders it
    // (markdownPipeline passes allowDangerousHtml + rehypeRaw). Without it
    // the live grid dropped the break entirely. Safety is unchanged: the
    // DOMPurify allow-list below (which always reserved `br`) strips
    // scripts, event handlers, and every other tag/attribute.
    allowDangerousHtml: true,
  });
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'em', 'strong', 'code', 's', 'del', 'br', 'span'],
    ALLOWED_ATTR: ['data-justify-cjk', 'data-md-widths'],
    ALLOW_DATA_ATTR: false,
  });
  return fragment.querySelector('table');
}

// Convert between explicit cell breaks and newlines in the draft value.
// Bare <br> variants match; attribute variants stay literal in the draft.
const decodeCellBreaks = (source: string) => source.replace(/<br\s*\/?>/gi, '\n');
const encodeCellBreaks = (value: string) => value.replace(/\n/g, '<br>');

// research/live-zoom-cursor-fix.md 追加四 — resolve a click on a cell to a
// character offset inside that cell, so begin() can place the input caret
// where the user clicked instead of selecting the whole value. The click
// target is the RENDERED cell content (the input only exists after begin()
// swaps it in), so this must run BEFORE the swap: caretRangeFromPoint maps
// the viewport coordinates to a caret range while the rendered text is
// still in the DOM, and the tree walk turns that range into an offset from
// the start of the cell's text. Unresolvable hits return null — jsdom has
// no caretRangeFromPoint, synthetic clicks (clientX/Y 0) land on the page
// top-left and fail the contains check, and an Element startContainer (a
// click on padding or an empty cell) never matches the text walk — the
// caller then places the caret at the end of the text.
function cellCaretOffset(cell: HTMLTableCellElement, x: number, y: number): number | null {
  if (typeof document.caretRangeFromPoint !== 'function') return null;
  try {
    const range = document.caretRangeFromPoint(x, y);
    if (!range || !cell.contains(range.startContainer)) return null;
    // 追加五 — the grid now renders real <br> elements, so the walk must
    // count each BR as one character: the decoded draft value holds exactly
    // one \n per BR, keeping click offsets aligned. Other elements are
    // skipped but their children still visited (plain-cell behavior is
    // unchanged).
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if ((node as Element).tagName === 'BR') return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      },
    });
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node === range.startContainer) {
        // A Text startContainer carries a real character offset; an Element
        // startContainer (the caret placed on a BR) maps to the BR's own
        // position — the offset accumulated before it.
        return offset + (node.nodeType === Node.TEXT_NODE ? range.startOffset : 0);
      }
      offset += node.nodeType === Node.TEXT_NODE ? node.nodeValue?.length ?? 0 : 1;
    }
  } catch {
    // The DOM can change under the click (a node replaced mid-hit) —
    // treat the hit as unresolvable rather than fail the edit.
  }
  return null;
}

class TableDom {
  readonly dom = document.createElement('div');
  private focusRoot?: Root;
  private readonly scroller = document.createElement('div');
  private readonly ruler = document.createElement('div');
  private readonly stopObserving = observeTableFrame(this.scroller, this.ruler);
  private readonly menu = document.createElement('details');
  private readonly menuTrigger = document.createElement('summary');
  private readonly menuPanel = document.createElement('div');
  private readonly notice = document.createElement('div');
  private readonly listMarker = document.createElement('span');
  private readonly actionButtons = new Map<LiveTableAction, HTMLButtonElement>();
  private cells: HTMLTableCellElement[][] = [];
  private selected: LiveTablePosition = { row: 0, column: 0 };
  private readonly closeMenuOutside = (event: Event) => {
    if (!this.menu.open) return;
    const target = event.target as Node | null;
    if (target && (this.dom.contains(target) || this.menuPanel.contains(target))) return;
    this.closeMenu();
  };

  private readonly positionMenu = () => {
    const editor = this.view.dom.getBoundingClientRect();
    const scroller = this.view.scrollDOM.getBoundingClientRect();
    const anchor = this.menuTrigger.getBoundingClientRect();
    if (!editor.width || !editor.height) return;

    const gap = 4;
    const top = Math.max(0, editor.top, scroller.top);
    const bottom = Math.min(window.innerHeight, editor.bottom, scroller.bottom);
    if (anchor.bottom <= top || anchor.top >= bottom) {
      this.closeMenu();
      return;
    }
    const left = Math.max(0, editor.left, scroller.left) + gap;
    const right = Math.min(window.innerWidth, editor.right, scroller.right) - gap;
    this.menuPanel.style.maxWidth = `${Math.max(0, right - left)}px`;

    const menuHeight = this.menuPanel.scrollHeight + this.menuPanel.offsetHeight - this.menuPanel.clientHeight;
    const roomBelow = bottom - anchor.bottom - 2 * gap;
    const roomAbove = anchor.top - top - 2 * gap;
    const opensBelow = roomBelow >= menuHeight || roomBelow >= roomAbove;
    this.menuPanel.style.maxHeight = `${Math.max(0, opensBelow ? roomBelow : roomAbove)}px`;

    const width = this.menuPanel.offsetWidth;
    const panelLeft = Math.max(left, Math.min(anchor.right, right) - width);
    const panelTop = opensBelow ? anchor.bottom + gap : anchor.top - gap - this.menuPanel.offsetHeight;
    this.menuPanel.style.left = `${panelLeft - editor.left}px`;
    this.menuPanel.style.top = `${panelTop - editor.top}px`;
  };

  private readonly syncMenu = () => {
    if (this.menu.open && this.dom.isConnected) {
      // Place the panel above the scroller's stacking context and outside its clip.
      if (this.menuPanel.parentElement !== this.view.dom) this.view.dom.append(this.menuPanel);
      this.view.scrollDOM.addEventListener('scroll', this.positionMenu, { passive: true });
      window.addEventListener('resize', this.positionMenu);
      this.positionMenu();
      return;
    }
    this.view.scrollDOM.removeEventListener('scroll', this.positionMenu);
    window.removeEventListener('resize', this.positionMenu);
    if (this.menuPanel.parentElement !== this.menu) this.menu.append(this.menuPanel);
  };

  private readonly handleMenuKey = (event: KeyboardEvent) => {
    if (!this.menu.open) return;
    const escape = event.key === 'Escape';
    const backToTrigger = event.key === 'Tab' && event.shiftKey &&
      event.target === this.menuPanel.querySelector('button:not(:disabled)');
    if (!escape && !backToTrigger) return;
    event.preventDefault();
    event.stopPropagation();
    if (escape) this.closeMenu();
    this.menuTrigger.focus();
  };

  constructor(readonly view: EditorView, private table: MarkdownLiveTable) {
    this.dom.className = 'cm-live-table';
    this.dom.dataset.liveFrom = String(table.from);
    this.dom.dataset.liveTo = String(table.to);
    this.dom.classList.toggle('cm-live-selected', selectionCoversRange(view.state, table.from, table.to));
    this.scroller.className = 'cm-live-table-scroll md-table-wrap';
    this.menu.className = 'cm-live-table-menu';
    this.listMarker.className = 'cm-live-table-list-marker';
    this.listMarker.setAttribute('aria-hidden', 'true');
    this.notice.className = 'cm-live-table-conflict';
    this.notice.hidden = true;
    this.notice.setAttribute('role', 'alert');
    this.notice.append(label('livePreview.tableConflict'), button(label('livePreview.tableDiscard'), () => {
      const draft = drafts.get(view);
      if (draft?.owner === this) this.finish(draft, false, true);
    }));

    const summary = this.menuTrigger;
    const menuLabel = `${label('table.handle.rowActions')} / ${label('table.handle.colActions')}`;
    summary.className = 'code-act-btn';
    summary.tabIndex = 0;
    summary.title = menuLabel;
    summary.setAttribute('aria-label', menuLabel);
    summary.textContent = '⋯';
    const controls = this.menuPanel;
    controls.className = 'cm-live-table-menu-panel';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', menuLabel);
    for (const [action, key] of actions) {
      const actionButton = button(label(key), () => this.changeStructure(action));
      this.actionButtons.set(action, actionButton);
      controls.append(actionButton);
    }
    controls.append(button(label('livePreview.editSource'), () => this.openSource()));
    this.menu.append(summary, controls);
    this.menu.addEventListener('toggle', this.syncMenu);
    this.menu.addEventListener('keydown', this.handleMenuKey);
    controls.addEventListener('keydown', this.handleMenuKey);
    summary.addEventListener('keydown', (event) => {
      if (!this.menu.open || event.key !== 'Tab' || event.shiftKey) return;
      const first = controls.querySelector<HTMLButtonElement>('button:not(:disabled)');
      if (!first) return;
      event.preventDefault();
      first.focus();
    });
    document.addEventListener('pointerdown', this.closeMenuOutside, true);
    const toolbar = document.createElement('div');
    toolbar.className = 'md-focus-entry';
    const width = button('', () => {
      const wide = this.dom.toggleAttribute('data-wide');
      width.setAttribute('aria-pressed', String(wide));
      width.title = label(wide ? 'table.focusView.restoreWidth' : 'table.focusView.widen');
      width.innerHTML = wide ? restoreIcon : widenIcon;
      this.view.requestMeasure();
    });
    width.className = 'code-act-btn md-table-width';
    width.title = label('table.focusView.widen');
    width.setAttribute('aria-label', width.title);
    width.setAttribute('aria-pressed', 'false');
    width.innerHTML = widenIcon;
    const expand = button('', () => this.openFocus());
    expand.innerHTML = focusIcon;
    expand.title = label('table.focusView.expand');
    expand.setAttribute('aria-label', expand.title);
    expand.className = 'code-act-btn cm-live-table-expand';
    toolbar.append(width, expand, this.menu);
    this.dom.append(this.listMarker, this.scroller, toolbar, this.notice);
    this.updateListLayout();
    this.dom.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (drafts.has(view)) return;
      const key = event.key.toLowerCase();
      const command = key === 'z' ? (event.shiftKey ? redo : undo) : key === 'y' && !event.shiftKey ? redo : null;
      if (command?.(view)) event.preventDefault();
    });
    this.draw();
  }

  private openFocus() {
    if (!commitMarkdownLiveTableCell(this.view) || !isCurrent(this.view, this.table)) return;
    const liveTable = this.scroller.querySelector('table');
    if (!liveTable || !liveTable.isConnected) return;
    this.closeMenu();
    // The portal is mounted on demand, not once per table in a long document.
    this.focusRoot ??= createRoot(document.createElement('div'));
    this.focusRoot.render(createElement(TableFocusView, {
      liveTable,
      sourceLine: this.view.state.doc.lineAt(this.table.from).number,
      onClose: () => this.closeFocus(),
    }));
  }

  private closeFocus() {
    const root = this.focusRoot;
    this.focusRoot = undefined;
    if (root) queueMicrotask(() => root.unmount());
  }

  private closeMenu() {
    this.menu.open = false;
    this.syncMenu();
  }

  update(table: MarkdownLiveTable) {
    const draft = drafts.get(this.view);
    this.table = table;
    this.dom.dataset.liveFrom = String(table.from);
    this.dom.dataset.liveTo = String(table.to);
    this.updateListLayout();
    if (draft?.owner === this) {
      if (draft.table.from === table.from && draft.table.source === table.source && !draft.conflicted) {
        draft.table = table;
      } else {
        this.conflict(draft);
      }
      return;
    }
    this.draw();
  }

  private updateListLayout() {
    this.dom.toggleAttribute('data-nested', this.table.listDepth > 0);
    this.dom.style.setProperty('--cm-live-table-list-depth', String(this.table.listDepth));
    this.listMarker.textContent = this.table.listMarker ?? '';
    this.listMarker.hidden = !this.table.listMarker;
  }

  private draw() {
    let display: HTMLTableElement | null = null;
    try {
      display = renderLiveTable(this.table);
    } catch {
      // Source text remains editable when the inline renderer fails.
    }
    const rendered = display?.rows;
    const sameShape = this.cells.length === this.table.rows.length
      && this.cells[0]?.length === this.table.alignments.length;
    const table = sameShape ? this.scroller.querySelector('table')! : document.createElement('table');
    table.dataset.mdWidths = display?.dataset.mdWidths ?? '';
    if (sameShape) {
      // Keep the next cell under the pointer when a blur commits the old
      // cell before the click that is about to activate the new one.
      this.cells.forEach((row, rowIndex) => row.forEach((cell, column) => this.updateCell(cell, rowIndex, column, rendered)));
      applyTableLayout(table);
      return;
    }

    const head = table.createTHead();
    const body = table.createTBody();
    this.cells = this.table.rows.map((_row, rowIndex) => {
      const tr = (rowIndex === 0 ? head : body).insertRow();
      return this.table.alignments.map((_, column) => {
        const position = { row: rowIndex, column };
        const cell = document.createElement(rowIndex === 0 ? 'th' : 'td');
        if (rowIndex === 0) cell.scope = 'col';
        cell.tabIndex = 0;
        this.updateCell(cell, rowIndex, column, rendered);
        cell.addEventListener('mousedown', (event) => {
          if (event.button !== 0 || event.target instanceof HTMLTextAreaElement) return;
          // The grid owns activation on click. Cancel the browser's native
          // focus/selection so a partially visible cell isn't scrolled into
          // view, and so CodeMirror's mousedown path sees defaultPrevented
          // and leaves the document selection alone. An open draft textarea
          // is excluded above so its own caret placement stays native.
          event.preventDefault();
        });
        cell.addEventListener('focus', () => this.select(position));
        cell.addEventListener('click', (event) => {
          if (event.button !== 0) return;
          // A cell click belongs to the grid editor, never to a nested
          // rendered link/element that could navigate away.
          event.preventDefault();
          this.begin(position, event);
        });
        cell.addEventListener('keydown', (event) => {
          if (event.target !== cell || !['Enter', ' ', 'F2'].includes(event.key)) return;
          event.preventDefault();
          this.begin(position);
        });
        cell.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          this.select(position);
          this.menu.open = true;
          this.syncMenu();
          this.menuTrigger.focus();
        });
        tr.append(cell);
        return cell;
      });
    });
    applyTableLayout(table);
    this.scroller.replaceChildren(this.ruler, table);
    this.select({
      row: Math.min(this.selected.row, this.cells.length - 1),
      column: Math.min(this.selected.column, this.table.alignments.length - 1),
    });
  }

  private updateCell(cell: HTMLTableCellElement, row: number, column: number, rendered?: HTMLCollectionOf<HTMLTableRowElement>) {
    cell.style.textAlign = this.table.alignments[column] ?? '';
    const content = rendered?.[row]?.cells[column];
    cell.toggleAttribute('data-justify-cjk', content?.hasAttribute('data-justify-cjk') === true);
    const text = this.table.rows[row].cells[column]?.text ?? '';
    if (cell.dataset.source === text) return;
    cell.dataset.source = text;
    if (content) cell.replaceChildren(...content.childNodes);
    else cell.textContent = text;
  }

  private select(position: LiveTablePosition) {
    this.cells[this.selected.row]?.[this.selected.column]?.classList.remove('cm-live-table-selected');
    this.selected = position;
    this.cells[position.row]?.[position.column]?.classList.add('cm-live-table-selected');
    this.actionButtons.get('insertAbove')!.disabled = position.row === 0;
    this.actionButtons.get('deleteRow')!.disabled = position.row === 0;
    this.actionButtons.get('deleteColumn')!.disabled = this.table.alignments.length === 1;
  }

  private closeOtherSource() {
    const active = currentMarkdownLiveSource(this.view.state);
    if (active === null) return;
    if (active.kind === 'table' && active.from === this.table.from && active.to === this.table.to) return;
    this.view.dispatch({ effects: setMarkdownLiveSource.of(null) });
  }

  private begin(position: LiveTablePosition, source?: MouseEvent) {
    const { state } = this.view;
    if (state.readOnly || isInlineDiffActive(state)) return;
    const previous = drafts.get(this.view);
    if (previous?.owner === this && previous.position.row === position.row && previous.position.column === position.column) return;
    if (!commitMarkdownLiveTableCell(this.view) || !isCurrent(this.view, this.table)) return;
    this.closeOtherSource();
    const cell = this.cells[position.row]?.[position.column];
    if (!cell?.isConnected) return;
    // Resolve the click while the rendered content is still in the cell —
    // the swap below replaces it (see cellCaretOffset).
    const caretOffset = source ? cellCaretOffset(cell, source.clientX, source.clientY) : null;
    // A grid cell owns its focus without moving the CodeMirror selection.
    const activeSource = currentMarkdownLiveSource(this.view.state);
    if (activeSource?.kind === 'table' && activeSource.from === this.table.from && activeSource.to === this.table.to) {
      this.view.dispatch({ selection: { anchor: this.table.from } });
      if (!cell.isConnected) return;
    }
    this.closeMenu();
    this.select(position);
    const sourceText = this.table.rows[position.row].cells[position.column]?.text ?? '';
    const value = decodeCellBreaks(sourceText);
    const input = document.createElement('textarea');
    input.rows = 1;
    input.wrap = 'soft';
    // Stable class (PRD §13.2): WorkArea-level Esc guards query this to let
    // an in-flight cell draft OWN the Esc key (cancel the draft) instead of
    // exiting the live fullscreen editor. Only exists while the draft is
    // open — finish()/destroy() always remove the input from the DOM.
    input.className = 'cm-live-table-draft-input';
    input.setAttribute('aria-label', label('livePreview.tableCell', position));
    input.value = value;
    const draft: CellDraft = {
      owner: this, doc: this.view.state.doc, table: this.table, position,
      cell, previousContent: [...cell.childNodes], input,
      hasExplicitBreaks: value !== sourceText, composing: false, conflicted: false,
    };
    drafts.set(this.view, draft);
    let compositionFrame: number | null = null;
    input.addEventListener('compositionstart', () => { draft.composing = true; });
    input.addEventListener('compositionend', () => {
      draft.composing = false;
      // A blur can precede compositionend and its final input event.
      if (compositionFrame !== null) return;
      compositionFrame = requestAnimationFrame(() => {
        compositionFrame = null;
        if (document.activeElement !== input) this.finish(draft, true);
      });
    });
    input.addEventListener('blur', () => {
      if (compositionFrame === null) this.finish(draft, true);
    });
    input.addEventListener('keydown', (event) => this.handleDraftKey(event, draft));
    const editor = document.createElement('span');
    editor.className = 'cm-live-table-cell-editor';
    const fitDraft = () => {
      // Collapse the textarea for measurement so deleting lines can shrink it.
      input.style.height = '0px';
      const height = input.scrollHeight;
      input.style.removeProperty('height');
      if (height === 0 || editor.style.minHeight === `${height}px`) return;
      editor.style.minHeight = `${height}px`;
      this.view.requestMeasure();
    };
    input.addEventListener('input', fitDraft);
    const placeholder = document.createElement('span');
    placeholder.setAttribute('aria-hidden', 'true');
    // The rendered text holds the row height and column width while the input is open.
    placeholder.append(...draft.previousContent);
    editor.append(placeholder, input);
    cell.replaceChildren(editor);
    fitDraft();
    if (typeof ResizeObserver !== 'undefined') {
      let width = editor.clientWidth;
      draft.resizeObserver = new ResizeObserver(() => {
        const nextWidth = editor.clientWidth;
        if (nextWidth === width) return;
        width = nextWidth;
        fitDraft();
      });
      draft.resizeObserver.observe(editor);
    }
    input.focus({ preventScroll: true });
    // Mouse activation places the caret AT the click (end-of-text when the
    // hit cannot be resolved) — never a select-all, so the first keystroke
    // does not wipe the cell. Keyboard activation (Enter/Space/F2, Tab
    // navigation) keeps the spreadsheet "type to replace" select-all.
    if (source) {
      const offset = caretOffset === null ? input.value.length : Math.min(Math.max(caretOffset, 0), input.value.length);
      input.setSelectionRange(offset, offset);
    } else {
      input.select();
    }
  }

  private handleDraftKey(event: KeyboardEvent, draft: CellDraft) {
    if (!['Tab', 'Enter', 'Escape'].includes(event.key)) return;
    // Keep Enter inside the draft so it can't insert a CodeMirror line.
    event.stopPropagation();
    if (event.isComposing || draft.composing) return;
    // Enter inserts a newline in cells opened with an explicit break.
    if (event.key === 'Enter' && draft.hasExplicitBreaks) return;
    event.preventDefault();
    if (event.key === 'Escape' || event.key === 'Enter') {
      this.finish(draft, event.key === 'Enter', true);
      return;
    }
    const width = this.table.alignments.length;
    const step = event.shiftKey ? -1 : 1;
    const index = draft.position.row * width + draft.position.column + step;
    if (!this.finish(draft, true)) return;
    if (index >= 0 && index < width * this.cells.length) {
      this.begin({ row: Math.floor(index / width), column: index % width });
      return;
    }
    this.view.dispatch({ selection: { anchor: step < 0 ? this.table.from : this.table.to } });
    this.view.focus();
  }

  finish(draft: CellDraft, apply: boolean, focusCell = false): boolean {
    if (drafts.get(this.view) !== draft) return true;
    if (apply && draft.composing) return false;
    const { state } = this.view;
    if (apply && (state.readOnly || isInlineDiffActive(state) || draft.conflicted || draft.doc !== state.doc || !isCurrent(this.view, draft.table))) {
      this.conflict(draft);
      return false;
    }

    drafts.delete(this.view);
    draft.resizeObserver?.disconnect();
    this.notice.hidden = true;
    const original = draft.table.rows[draft.position.row].cells[draft.position.column]?.text ?? '';
    // 追加五 — compare against the DECODED original (an untouched <br/>
    // variant must not produce a normalization commit) and hand the model
    // the ENCODED value: a raw \n written to the source would split the
    // table row (row-integrity invariant). cellChange's trim/pipe escaping
    // is unchanged.
    const changes = apply && draft.input.value !== decodeCellBreaks(original)
      ? markdownLiveTableCellChange(draft.table, draft.position, encodeCellBreaks(draft.input.value))
      : null;
    draft.cell.replaceChildren(...draft.previousContent);
    if (draft.cell.isConnected) this.view.requestMeasure();
    if (draft.conflicted) this.draw();
    if (changes) this.view.dispatch({ changes, annotations: isolateHistory.of('full'), userEvent: 'input' });
    if (focusCell) this.cells[draft.position.row]?.[draft.position.column]?.focus({ preventScroll: true });
    return true;
  }

  conflict(draft: CellDraft) {
    draft.conflicted = true;
    this.notice.hidden = false;
  }

  private changeStructure(action: LiveTableAction) {
    const { state } = this.view;
    if (state.readOnly || isInlineDiffActive(state) || !commitMarkdownLiveTableCell(this.view) || !isCurrent(this.view, this.table)) return;
    this.closeOtherSource();
    const change = markdownLiveTableStructureChange(this.table, this.selected, action);
    if (!change) return;
    const { changes, insertedCell } = change;
    this.closeMenu();
    this.view.dispatch({ changes, annotations: isolateHistory.of('full'), userEvent: 'input' });
    if (insertedCell) {
      // The redraw can reuse a different widget DOM for this source range.
      const table = Array.from(this.view.contentDOM.querySelectorAll<HTMLElement>('.cm-live-table'), (dom) => widgets.get(dom))
        .find((widget) => widget?.table.from === changes.from);
      table?.begin(insertedCell);
      return;
    }
    this.cells[this.selected.row]?.[this.selected.column]?.focus({ preventScroll: true });
  }

  private openSource() {
    if (!commitMarkdownLiveTableCell(this.view) || !isCurrent(this.view, this.table)) return;
    this.closeMenu();
    const { from, to } = this.table;
    this.view.dispatch({
      effects: setMarkdownLiveSource.of({ from, to, kind: 'table' }),
      selection: { anchor: from },
      scrollIntoView: true,
    });
    this.view.focus();
  }

  destroy() {
    this.stopObserving?.();
    this.closeFocus();
    document.removeEventListener('pointerdown', this.closeMenuOutside, true);
    this.menu.removeEventListener('toggle', this.syncMenu);
    this.closeMenu();
    const draft = drafts.get(this.view);
    if (draft?.owner !== this) return;
    // The editor can recycle a widget when an external edit removes the
    // table or when its viewport goes away. Give the preserved draft a home.
    queueMicrotask(() => {
      if (drafts.get(this.view) !== draft || this.dom.isConnected) return;
      draft.resizeObserver?.disconnect();
      if (!this.view.dom.isConnected || !this.view.state.field(tableField, false)) {
        drafts.delete(this.view);
        return;
      }
      if (!this.finish(draft, true)) this.view.dispatch({ effects: recoverTableDraft.of(true) });
    });
  }
}

export function commitMarkdownLiveTableCell(view: EditorView): boolean {
  const draft = drafts.get(view);
  if (!draft) return true;
  return draft.owner.finish(draft, true, document.activeElement === draft.input);
}

class TableWidget extends WidgetType {
  constructor(readonly table: MarkdownLiveTable) { super(); }

  eq(other: TableWidget): boolean {
    return this.table.from === other.table.from && this.table.source === other.table.source && this.table.listDepth === other.table.listDepth;
  }

  toDOM(view: EditorView): HTMLElement {
    const table = new TableDom(view, this.table);
    widgets.set(table.dom, table);
    return table.dom;
  }

  updateDOM(dom: HTMLElement): boolean {
    const table = widgets.get(dom);
    if (!table) return false;
    table.update(this.table);
    return true;
  }

  destroy(dom: HTMLElement) { widgets.get(dom)?.destroy(); }

  get estimatedHeight(): number { return this.table.rows.length * 42 + 2; }
}

class TableSourceActions extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-live-table-source-actions';
    const preview = button(label('livePreview.tablePreview'), () => {
      const source = currentMarkdownLiveSource(view.state);
      if (!source) return;
      view.dispatch({ effects: setMarkdownLiveSource.of(null), selection: { anchor: source.from } });
      view.focus();
    });
    preview.addEventListener('mousedown', (event) => event.preventDefault());
    dom.append(preview);
    return dom;
  }
}

const tableSourceActions = Decoration.widget({ widget: new TableSourceActions(), block: true, side: -1 });

interface TableViewState {
  tables: readonly MarkdownLiveTable[];
  decorations: DecorationSet;
}

const tableContainers = new Set(['Document', 'BulletList', 'OrderedList', 'ListItem']);

function readTables(state: EditorState, cached: readonly MarkdownLiveTable[] = []): MarkdownLiveTable[] {
  const tables: MarkdownLiveTable[] = [];
  const cache = new Map(cached.map((table) => [table.from, table]));
  // Tables inside a rendered container are drawn by the container's reading
  // pipeline, never as a separate live grid. The range being source-edited
  // is excluded from that container set, but the source provider suppresses
  // every nested widget inside it.
  const activeContainers = activeContainerBlocks(state, currentMarkdownLiveSource(state));
  syntaxTree(state).iterate({ enter(node) {
    if (node.name !== 'Table') return tableContainers.has(node.name);
    let listDepth = 0;
    for (let parent = node.node.parent; parent; parent = parent.parent) {
      if (parent.name === 'ListItem') listDepth++;
    }
    const from = state.doc.lineAt(node.from).from;
    const to = state.doc.lineAt(node.to).to;
    if (activeContainers.some((container) => from < container.to && container.from < to)) return false;
    const previous = cache.get(from);
    const table = previous?.to === to && previous.listDepth === listDepth && state.doc.sliceString(from, to) === previous.source
      ? previous
      : readMarkdownLiveTable(state, node.node, listDepth);
    if (table) tables.push(table);
    return false;
  } });
  return tables;
}

function decorateTables(state: EditorState, tables: readonly MarkdownLiveTable[]): DecorationSet {
  // The diff's per-line controls need the source lines underneath the grid.
  if (isInlineDiffActive(state)) return Decoration.none;
  const source = currentMarkdownLiveSource(state);
  return Decoration.set(tables.flatMap((table) => {
    const from = table.from;
    const to = table.to;
    if (source !== null && source.from < to && from < source.to) {
      return source.kind === 'table' ? [tableSourceActions.range(from)] : [];
    }
    return Decoration.replace({ widget: new TableWidget(table), block: true }).range(from, to);
  }));
}

const tableField = StateField.define<TableViewState>({
  create(state) {
    const tables = readTables(state);
    return { tables, decorations: decorateTables(state, tables) };
  },
  update(previous, transaction) {
    const state = transaction.state;
    const sourceChanged = !sameMarkdownLiveSource(
      currentMarkdownLiveSource(transaction.startState),
      currentMarkdownLiveSource(state),
    );
    // The active source range can change which tables live inside a rendered
    // container, so a source change re-reads through the same start-keyed
    // cache.
    const reparse = transaction.docChanged || sourceChanged
      || syntaxTree(state) !== syntaxTree(transaction.startState);
    const tables = reparse ? readTables(state, previous.tables) : previous.tables;
    const diffChanged = isInlineDiffActive(state) !== isInlineDiffActive(transaction.startState);
    if (!reparse && !diffChanged) return previous;
    return { tables, decorations: decorateTables(state, tables) };
  },
  provide: (field) => EditorView.decorations.from(field, (table) => table.decorations),
});

const placeTableCaret = EditorView.updateListener.of(({ view, state, startState, selectionSet }) => {
  const { tables } = state.field(tableField);
  const source = currentMarkdownLiveSource(state);
  if ((!selectionSet && startState.field(tableField, false)?.tables === tables) || isInlineDiffActive(state)) return;
  const { ranges, mainIndex } = state.selection;
  const placed = ranges.map((range) => {
    if (!range.empty) return range;
    const table = tables.find(({ from, to }) => from < range.head && range.head < to);
    if (!table || (source?.kind === 'table' && source.from === table.from && source.to === table.to)) return range;
    if (ranges.some((other) => !other.empty && table.from < other.to && other.from < table.to)) return range;
    // Saved carets can land inside a grid. Put them on the adjacent source
    // line so the grid stays visible and typing cannot modify a hidden cell.
    const position = table.from > 0 ? table.from - 1 : Math.min(table.to + 1, state.doc.length);
    return EditorSelection.cursor(position);
  });
  if (placed.some((range, i) => range !== ranges[i])) {
    view.dispatch({ selection: EditorSelection.create(placed, mainIndex) });
  }
});

const updateDraft = ViewPlugin.fromClass(class {
  update(update: ViewUpdate) {
    const draft = drafts.get(update.view);
    if (!draft || !update.docChanged || draft.conflicted || draft.doc !== update.startState.doc) return;
    const from = update.changes.mapPos(draft.table.from, 1);
    const to = update.changes.mapPos(draft.table.to, -1);
    const table = update.state.field(tableField, false)?.tables.find((candidate) => candidate.from === from && candidate.to === to);
    if (table?.source === draft.table.source) {
      draft.table = table;
      draft.doc = update.state.doc;
    } else {
      draft.owner.conflict(draft);
    }
  }
});

function createRecoveryPanel(view: EditorView) {
  const dom = document.createElement('div');
  dom.className = 'cm-live-table-conflict';
  dom.setAttribute('role', 'alert');
  const draft = drafts.get(view);
  // Preserve actual newlines in a recovered draft.
  const input: HTMLInputElement | HTMLTextAreaElement = draft?.input.value.includes('\n')
    ? document.createElement('textarea')
    : document.createElement('input');
  if (input instanceof HTMLInputElement) input.type = 'text';
  input.readOnly = true;
  if (draft) {
    input.value = draft.input.value;
    input.setAttribute('aria-label', label('livePreview.tableCell', draft.position));
  }
  dom.append(label('livePreview.tableConflict'), input, button(label('livePreview.tableDiscard'), () => {
    drafts.delete(view);
    view.dispatch({ effects: recoverTableDraft.of(false) });
  }));
  return { dom };
}

const recoveryField = StateField.define<boolean>({
  create: () => false,
  update(previous, transaction) {
    for (const effect of transaction.effects) if (effect.is(recoverTableDraft)) return effect.value;
    return previous;
  },
  provide: (field) => showPanel.from(field, (recover) => recover ? createRecoveryPanel : null),
});

const tableTheme = EditorView.baseTheme({
  '.cm-live-table': {
    position: 'relative', display: 'flow-root', maxWidth: '100%', whiteSpace: 'normal',
    marginInlineStart: 'calc(var(--cm-live-table-list-depth, 0) * var(--md-list-indent, 1.4em))',
  },
  '.cm-live-table-list-marker': {
    position: 'absolute', insetBlockStart: '.35em', insetInlineEnd: '100%',
    width: 'var(--md-list-indent, 1.4em)', textAlign: 'center', fontVariantNumeric: 'tabular-nums',
    color: 'color-mix(in srgb, var(--rd-acc) 60%, var(--rd-faint))', pointerEvents: 'none',
  },
  '.cm-live-table-cell-editor': { position: 'relative', display: 'block', minHeight: '1lh' },
  '.cm-live-table-cell-editor:has(> span:empty)': { minInlineSize: '2em' },
  '.cm-live-table-cell-editor > span': { visibility: 'hidden' },
  '.cm-live-table-cell-editor textarea': {
    position: 'absolute', inset: '0', boxSizing: 'border-box', width: '100%', minWidth: '0', height: '100%', padding: '0',
    appearance: 'none', background: 'transparent', border: '0', outline: 'none', boxShadow: 'none',
    color: 'inherit', font: 'inherit', fontVariantNumeric: 'inherit', letterSpacing: 'inherit', textAlign: 'inherit',
    caretColor: 'var(--rd-acc, var(--acc))',
    resize: 'none', overflow: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'inherit', wordBreak: 'inherit',
  },
  '.cm-live-table th:focus-visible, .cm-live-table td:focus-visible, .cm-live-table:has(.cm-live-table-menu[open]) .cm-live-table-selected': {
    outline: '2px solid var(--rd-acc, var(--acc))', outlineOffset: '-2px',
  },
  '.cm-live-table-menu summary': { listStyle: 'none' },
  '.cm-live-table-menu summary::-webkit-details-marker': { display: 'none' },
  '.cm-live-table-menu > .cm-live-table-menu-panel': { display: 'none' },
  '.cm-live-table-menu-panel': {
    position: 'absolute', zIndex: '2', display: 'grid', boxSizing: 'border-box', overflowY: 'auto',
    width: 'max-content', padding: '4px',
    border: '1px solid var(--rd-line, var(--brd))', borderRadius: '6px',
    backgroundColor: 'var(--doc-bg)', boxShadow: '0 2px 8px rgba(0,0,0,.12)',
    color: 'var(--rd-text, var(--t1))', fontFamily: 'var(--font-ui)', fontSize: 'var(--ui-font-size)', lineHeight: '1.5',
  },
  '.cm-live-table-menu-panel button': { minWidth: '0', padding: '0.3em 0.55em', borderRadius: '3px', textAlign: 'start' },
  '.cm-live-table-menu-panel button:hover:not(:disabled)': { backgroundColor: 'var(--hov)' },
  '.cm-live-table-menu-panel button:disabled': { opacity: '0.45' },
  '.cm-live-table-source-actions': { display: 'flex', justifyContent: 'flex-end', paddingBlock: '0.2rem' },
  '.cm-live-table-source-actions button': {
    padding: '0.25rem 0.5rem', border: '1px solid var(--rd-line, var(--brd))', borderRadius: '5px',
    color: 'var(--rd-muted)', backgroundColor: 'var(--rd-fill)', font: '500 12px / 1.4 var(--font-ui)', textAlign: 'center',
  },
  '.cm-live-table-source-actions button:hover': { color: 'var(--rd-text)', backgroundColor: 'var(--hov)' },
  '.cm-live-table-conflict': {
    display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center',
    padding: '0.35rem', color: 'inherit', backgroundColor: 'var(--surf)',
  },
  '.cm-live-table-conflict button': {
    border: '1px solid var(--brd)', borderRadius: '4px', color: 'inherit', backgroundColor: 'var(--surf)', padding: '0.2rem 0.4rem',
  },
  '.cm-live-table-conflict[hidden]': { display: 'none' },
});

export const markdownLiveTableExtension: Extension = [
  tableField,
  placeTableCaret,
  recoveryField,
  updateDraft,
  EditorView.atomicRanges.of((view) => view.state.field(tableField).decorations),
  tableTheme,
];

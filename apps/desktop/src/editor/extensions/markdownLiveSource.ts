import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { revealRangeForSource } from './markdownLiveSourceReveal';

/**
 * The one block whose raw Markdown is open in the live editor.
 *
 * Selection is deliberately NOT the trigger. A reader dragging a selection
 * across a table, a fenced block or a container must keep the rendered
 * surface mounted; otherwise content reflows under the pointer and the
 * selection covers source instead of what the reader selected. Only an
 * explicit edit action, a navigation target that would otherwise be hidden,
 * or the authoring guard (typing completes block syntax under the caret)
 * enters this state. While open, a document change re-resolves the range
 * against the current parse; otherwise it ends when the caret leaves the
 * range or an explicit action clears it.
 */
export type MarkdownLiveSourceKind =
  | 'code'
  | 'mermaid'
  | 'math'
  | 'image'
  | 'container'
  | 'table';

export interface MarkdownLiveSourceRange {
  from: number;
  to: number;
  kind: MarkdownLiveSourceKind;
}

export const setMarkdownLiveSource = StateEffect.define<MarkdownLiveSourceRange | null>();

const BLOCK_START_HINT = /^\s*(?:`{3,}|~{3,}|:{3,}[A-Za-z])/;
const TABLE_RULE_HINT = /^\s*\|?\s*:?-{3,}:?\s*\|/;
const INLINE_MATH_HINT = /\$\$|\$[^$\n]+\$/;
const IMAGE_HINT = /!\[[^\]]*\]\([^)]*\)/;

function changedLinesMayHoldBlock(transaction: Transaction): boolean {
  const doc = transaction.state.doc;
  let found = false;
  transaction.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    if (found) return;
    const inserted = doc.sliceString(fromB, toB);
    // A table rule / formula / image only becomes a hidden block on the
    // keystroke that puts its closing marker in place (or on a deletion /
    // undo that repairs it). Later prose typing on the same line must not
    // keep resolving the whole document.
    const repairs = inserted.length === 0;
    const tableCandidate = repairs || /[|\-:]/.test(inserted);
    const mathCandidate = repairs || inserted.includes('$');
    const imageCandidate = repairs || inserted.includes(')');
    const first = doc.lineAt(Math.min(fromB, doc.length)).number;
    const last = doc.lineAt(Math.min(toB, doc.length)).number;
    for (let number = first; number <= last; number++) {
      const text = doc.line(number).text;
      if (BLOCK_START_HINT.test(text)
        || (tableCandidate && TABLE_RULE_HINT.test(text))
        || (mathCandidate && INLINE_MATH_HINT.test(text))
        || (imageCandidate && IMAGE_HINT.test(text))) {
        found = true;
        return;
      }
    }
  });
  return found;
}

const markdownLiveSourceField = StateField.define<MarkdownLiveSourceRange | null>({
  create: () => null,
  update(value, transaction) {
    // Ranges are mapped first; transaction effects and authoring targets are
    // expressed in the post-change document.
    let next = value && transaction.docChanged
      ? {
        ...value,
        from: transaction.changes.mapPos(value.from, -1),
        to: transaction.changes.mapPos(value.to, 1),
      }
      : value;
    let explicitlySet = false;
    for (const effect of transaction.effects) {
      if (effect.is(setMarkdownLiveSource)) {
        next = effect.value;
        explicitlySet = true;
      }
    }
    // Authoring guard: when typing completes block syntax under the caret
    // (closing a fence, typing a table delimiter, growing an unclosed
    // container), keep that block in source for this same transaction. A
    // widget must never materialize under the cursor mid-sentence.
    const userEdit = transaction.isUserEvent('input')
      || transaction.isUserEvent('delete')
      || transaction.isUserEvent('undo')
      || transaction.isUserEvent('redo');
    const authoring = !explicitlySet && transaction.docChanged
      && userEdit
      && changedLinesMayHoldBlock(transaction);
    if (!explicitlySet && transaction.docChanged) {
      const selection = transaction.state.selection;
      if (selection.ranges.length === 1 && selection.main.empty && (next !== null || authoring)) {
        const target = revealRangeForSource(transaction.state, selection.main.head, selection.main.head);
        // While a source block is open, follow the current parse (a table row
        // written in source extends the table; a newline after it ends the
        // source edit). A freshly authored construct opens source when its
        // syntax first comes into being.
        if (next !== null) next = target;
        else if (target) next = target;
      }
    }
    if (next && transaction.selection) {
      const active = next;
      const intersects = transaction.state.selection.ranges.some(
        (range) => range.from <= active.to && range.to >= active.from,
      );
      if (!intersects) next = null;
    }
    return next;
  },
});

export function currentMarkdownLiveSource(state: EditorState): MarkdownLiveSourceRange | null {
  return state.field(markdownLiveSourceField, false) ?? null;
}

/** True when the live source-edit extension is part of this state (including
 *  when no block is currently open). Non-live editors skip reveal resolution. */
export function hasMarkdownLiveSource(state: EditorState): boolean {
  return state.field(markdownLiveSourceField, false) !== undefined;
}

export function sameMarkdownLiveSource(
  a: MarkdownLiveSourceRange | null,
  b: MarkdownLiveSourceRange | null,
): boolean {
  return a === b || (a !== null && b !== null && a.from === b.from && a.to === b.to && a.kind === b.kind);
}

export function markdownLiveSourceIntersects(state: EditorState, from: number, to: number): boolean {
  const source = currentMarkdownLiveSource(state);
  return source !== null && from < source.to && source.from < to;
}

export function selectionCoversRange(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => !range.empty && range.from < to && from < range.to);
}

/**
 * Rendered blocks are atomic, so CodeMirror draws their text selection only
 * underneath the replacement widget. The veil paints the same selection ink
 * over a fully covered block, keeping Select All and cross-block drags
 * visually continuous without touching document geometry.
 */
const liveSelectionVeil = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      this.sync();
    }

    update(update: ViewUpdate) {
      if (update.selectionSet || update.docChanged || update.viewportChanged) this.sync();
    }

    private sync() {
      const selected = this.view.state.selection.ranges.filter((range) => !range.empty);
      for (const element of this.view.contentDOM.querySelectorAll<HTMLElement>('[data-live-from][data-live-to]')) {
        const from = Number(element.dataset.liveFrom);
        const to = Number(element.dataset.liveTo);
        element.classList.toggle(
          'cm-live-selected',
          selected.some((range) => range.from < to && from < range.to),
        );
      }
    }
  },
);

export const markdownLiveSourceExtension: Extension = [markdownLiveSourceField, liveSelectionVeil];

// @vitest-environment jsdom
// Round-trip anchors (PRD §3: 往返不同视图时以原文位置保留光标或阅读锚点).
// These are the pure measurements WorkArea's mode-switch subscription uses
// (editorReadingAnchor before leaving edit/live, previewReadingAnchor before
// leaving preview), kept unit-testable so the coordinate math — CM document
// space via documentTop/block.top on one side, [data-source-line] DOM rects
// on the other — cannot silently drift.
//
// jsdom cannot lay out CodeMirror (real measurement collapses line heights
// to 0), so lineBlockAtHeight — the one measuring API editorViewportLine
// needs — is stubbed with its documented contract ("height interpreted
// relative to the top of the document") implemented from the estimated
// height map. documentTop, lineBlockAt, and doc.lineAt work unmeasured.
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { editorReadingAnchor, editorViewportLine, previewReadingAnchor } from './markdownViewAnchor';

let view: EditorView | undefined;

afterEach(() => { view?.destroy(); view = undefined; });

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, left: 0, right: 400, x: 0, y: top, width: 400, height, toJSON: () => ({}) } as DOMRect;
}

function openDoc(): { editor: EditorView; lineHeight: number } {
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
  const editor = new EditorView({ parent: document.body, state: EditorState.create({ doc: lines }) });
  view = editor;
  const lineHeight = editor.lineBlockAt(0).height;
  // Stub the measuring API: doc-space height → the line block whose range
  // contains that height, per EditorView.lineBlockAtHeight's contract.
  (editor as { lineBlockAtHeight: (height: number) => { from: number } }).lineBlockAtHeight = (height: number) => {
    const doc = editor.state.doc;
    const number = Math.min(doc.lines, Math.max(1, Math.floor(height / lineHeight) + 1));
    return editor.lineBlockAt(doc.line(number).from);
  };
  return { editor, lineHeight };
}

/** Simulate a scrolled editor: scrollDOM at screen `editorTop`, content scrolled by `scrollTop`. */
function mockScroll(editor: EditorView, editorTop: number, scrollTop: number): void {
  // documentTop = contentDOM rect top + padding; mocking the content rect to
  // editorTop - scrollTop - pad makes documentTop == editorTop - scrollTop,
  // so the doc-space height of the visible top edge == scrollTop exactly.
  const pad = editor.documentPadding.top;
  Object.defineProperty(editor.scrollDOM, 'getBoundingClientRect', { configurable: true, value: () => rect(editorTop, 400) });
  Object.defineProperty(editor.contentDOM, 'getBoundingClientRect', { configurable: true, value: () => rect(editorTop - scrollTop - pad, editor.contentHeight + pad) });
}

describe('editorViewportLine', () => {
  it('returns the line at the scrollDOM\'s visible top edge for a simulated scrollTop', () => {
    const { editor, lineHeight } = openDoc();
    mockScroll(editor, 100, 0);
    expect(editorViewportLine(editor)).toBe(1);
    mockScroll(editor, 100, lineHeight * 9 + 3);
    expect(editorViewportLine(editor)).toBe(10);
    mockScroll(editor, 100, lineHeight * 20);
    expect(editorViewportLine(editor)).toBe(21);
  });
});

describe('editorReadingAnchor', () => {
  it('anchors on the cursor line with its offset when the cursor line is visible', () => {
    const { editor, lineHeight } = openDoc();
    editor.dispatch({ selection: { anchor: editor.state.doc.line(20).from } });
    mockScroll(editor, 100, lineHeight * 15); // line 16 at the top edge
    expect(editorReadingAnchor(editor)).toEqual({ line: 20, offsetY: lineHeight * 4 });
  });

  it('falls back to the top visible line when the cursor line is outside the viewport', () => {
    const { editor, lineHeight } = openDoc();
    editor.dispatch({ selection: { anchor: editor.state.doc.line(50).from } });
    mockScroll(editor, 100, lineHeight * 10);
    expect(editorReadingAnchor(editor)).toEqual({ line: 11, offsetY: 0 });
  });
});

describe('previewReadingAnchor', () => {
  it('picks the visible block whose top is nearest the viewport top, with its offset', () => {
    const container = document.createElement('div');
    const block = (sourceLine: number, top: number, height: number) => {
      const el = document.createElement('p');
      el.dataset.sourceLine = String(sourceLine);
      Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: () => rect(top, height) });
      container.appendChild(el);
      return el;
    };
    block(12, 40, 30);   // bottom 70 <= viewport top 80 → outside
    block(15, 82, 60);   // first fully visible, top 2px below the edge
    block(23, 300, 60);  // visible but far below
    block(31, 460, 40);  // top >= viewport bottom 440 → outside
    Object.defineProperty(container, 'getBoundingClientRect', { configurable: true, value: () => rect(80, 360) });
    expect(previewReadingAnchor(container)).toEqual({ line: 15, offsetY: 2 });
  });

  it('skips zero-height and unparsable source lines and returns undefined when nothing is visible', () => {
    const container = document.createElement('div');
    const zero = document.createElement('p');
    zero.dataset.sourceLine = '5';
    Object.defineProperty(zero, 'getBoundingClientRect', { configurable: true, value: () => rect(90, 0) });
    container.appendChild(zero);
    const invalid = document.createElement('p');
    invalid.dataset.sourceLine = 'not-a-number';
    Object.defineProperty(invalid, 'getBoundingClientRect', { configurable: true, value: () => rect(100, 50) });
    container.appendChild(invalid);
    Object.defineProperty(container, 'getBoundingClientRect', { configurable: true, value: () => rect(80, 360) });
    expect(previewReadingAnchor(container)).toBeUndefined();
    invalid.dataset.sourceLine = '9';
    expect(previewReadingAnchor(container)).toEqual({ line: 9, offsetY: 20 });
  });
});

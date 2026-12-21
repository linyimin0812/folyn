// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { history, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { waitFor } from '@testing-library/react';
import {
  buildMarkdownLiveDecorations,
  type InlineRevealMode,
  markdownLivePreviewExtension,
} from './MarkdownLivePreviewExtension';

vi.mock('@/services/editorIoService', () => ({ openFile: vi.fn() }));
vi.mock('@/services/externalLinks', () => ({ openLinkByMode: vi.fn() }));
vi.mock('@/store/editorStore', () => ({ useEditorStore: { getState: () => ({ activeTabId: null }) } }));

const language = markdown({ base: markdownLanguage });

function hiddenText(state: EditorState, revealMode: InlineRevealMode = 'pointer'): string[] {
  const { atoms } = buildMarkdownLiveDecorations(state, [{ from: 0, to: state.doc.length }], undefined, revealMode);
  const ranges: string[] = [];
  atoms.between(0, state.doc.length, (from, to) => { ranges.push(state.sliceDoc(from, to)); });
  return ranges;
}

describe('Markdown live formatting', () => {
  it('only hides an unescaped horizontal rule outside code', () => {
    const doc = '第一段\n\\---\n第二段\n\n---\n\n行内 \\--- 示例\n\n```\n\\---\n```';
    const state = EditorState.create({ doc, extensions: language });
    expect(hiddenText(state)).toEqual(['---']);
  });

  it('never reveals syntax for pointer placement and limits keyboard reveal to collapsed carets', () => {
    const doc = '## Plan\n\n**first** and *second*\n\nTitle\n=====\n\nDone';
    const state = EditorState.create({
      doc,
      selection: EditorSelection.create([
        EditorSelection.cursor(doc.indexOf('Plan') + 1),
        EditorSelection.cursor(doc.indexOf('first') + 1),
        EditorSelection.range(doc.indexOf('second'), doc.indexOf('second') + 3),
      ]),
      extensions: [language, EditorState.allowMultipleSelections.of(true)],
    });

    // Pointer placement never turns rendered content back into Markdown.
    expect(hiddenText(state, 'pointer')).toEqual(['## ', '**', '**', '*', '*', '=====']);
    // A keyboard-placed collapsed caret reveals only its own spans. The range
    // inside `*second*` stays rendered even in keyboard mode.
    expect(hiddenText(state, 'keyboard')).toEqual(['*', '*', '=====']);
    expect(state.doc.toString()).toBe(doc);
  });

  it('reveals a syntax-owned range selection only for an explicit format operation', () => {
    const doc = 'See [label](url) now.';
    const from = doc.indexOf('url');
    const state = EditorState.create({
      doc,
      selection: { anchor: from, head: from + 3 },
      extensions: language,
    });
    // A pointer range inside the hidden destination stays rendered.
    expect(hiddenText(state, 'pointer').length).toBeGreaterThan(0);
    expect(hiddenText(state, 'keyboard').length).toBeGreaterThan(0);
    // The link formatting command owns this selection and reveals the
    // destination so the placeholder can be typed over.
    expect(hiddenText(state, 'format')).toEqual([]);
  });

  it('leaves frontmatter and unresolved link brackets in source', () => {
    const doc = '---\nlabel: **literal**\n---\n\n[missing] [known][ref]\n\n[ref]: ./one.md';
    const state = EditorState.create({ doc, extensions: language });

    expect(hiddenText(state)).toEqual(['[', '][ref]']);
  });

  it('renders struck bullets followed by a single dash as three editable items', () => {
    const doc = '~~- 完成~~\n~~- 复查~~\n-';
    const view = new EditorView({
      doc,
      extensions: [language, markdownLivePreviewExtension('test.md')],
      parent: document.body,
    });
    try {
      expect(view.dom.querySelector('.cm-live-heading, .cm-live-setext-mark')).toBeNull();
      const lines = view.dom.querySelectorAll('.cm-live-list-item');
      expect(Array.from(lines, line => line.textContent)).toEqual(['•完成', '•复查', '•']);
      expect(view.dom.querySelectorAll('.cm-live-list-marker-struck')).toHaveLength(2);
      expect(hiddenText(view.state, 'keyboard')).toEqual(['~~- ', '~~', '-']);
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });

  it('only promotes whole-line bullets and keeps real Setext headings', () => {
    const doc = '~~+ 完成~~\n+ 继续\n~~+ 复查~~\n\n~~- 标题~~\n---\n\n正文 ~~- 部分~~';
    const state = EditorState.create({ doc, extensions: language });
    expect(hiddenText(state)).toEqual(['~~+ ', '~~', '+ ', '~~+ ', '~~', '~~', '~~', '---', '~~', '~~']);
  });

  it('aligns whole-line struck ordered entries with the list markers', async () => {
    const doc = 'Notes\n\n1. Prepare\n~~2. Checked~~\n~~3. Review **limits**~~\n5. Publish';
    const view = new EditorView({
      doc,
      extensions: [language, markdownLivePreviewExtension('test.md')],
      parent: document.body,
    });
    const markers = () => Array.from(view.dom.querySelectorAll('.cm-live-list-marker'), (marker) => marker.textContent);
    try {
      expect(markers()).toEqual(['1.', '2.', '3.', '5.']);
      const struckMarker = view.dom.querySelector('.cm-live-list-marker-struck');
      expect(struckMarker?.closest('.cm-live-strike')).toBeNull();
      expect(struckMarker?.parentElement?.querySelector('.cm-live-strike')?.textContent).toBe('Checked');

      view.focus();
      view.dispatch({
        selection: { anchor: doc.indexOf('Checked') },
        userEvent: 'select.pointer',
      });
      await waitFor(() => expect(markers()).toEqual(['1.', '2.', '3.', '5.']));
      view.dispatch({
        selection: { anchor: doc.indexOf('Checked') },
        userEvent: 'select',
      });
      await waitFor(() => expect(markers()).toEqual(['1.', '3.', '5.']));
      const lines = Array.from(view.dom.querySelectorAll('.cm-live-list-item'), (line) => line.textContent);
      expect(lines).toContain('~~2. Checked~~');
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });

  it('keeps list syntax hidden when WebKit collapses a selection before mouseup', () => {
    const view = new EditorView({
      doc: '- **沙箱控制令牌**：说明',
      // Supply the browser's selection updates explicitly instead of hit-testing in jsdom.
      extensions: [language, EditorView.domEventHandlers({ mousedown: () => true }), markdownLivePreviewExtension('test.md')],
      parent: document.body,
    });
    try {
      view.dispatch({ selection: { anchor: 10, head: 4 }, userEvent: 'select.pointer' });
      view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      view.dispatch({ selection: { anchor: 4 }, userEvent: 'select' });
      expect(view.contentDOM.querySelector('.cm-live-syntax')).toBeNull();
      expect(view.contentDOM.querySelector('.cm-live-list-marker')).not.toBeNull();
      view.contentDOM.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      view.dispatch({ selection: { anchor: 5 }, userEvent: 'select' });
      expect(view.contentDOM.querySelector('.cm-live-syntax')).not.toBeNull();
    } finally {
      view.destroy();
    }
  });

  it('reveals heading syntax only after keyboard placement, never from pointer or focus changes', async () => {
    const view = new EditorView({
      doc: '# Review\n\nContinue.',
      extensions: [language, markdownLivePreviewExtension('test.md')],
      parent: document.body,
    });
    const other = document.body.appendChild(document.createElement('button'));
    const heading = () => view.contentDOM.querySelector('.cm-live-heading-1')?.textContent;

    try {
      // Initial, restored, and pointer-placed carets keep the rendered view.
      expect(heading()).toBe('Review');
      view.focus();
      view.dispatch({ selection: { anchor: 0 }, userEvent: 'select.pointer' });
      await waitFor(() => expect(heading()).toBe('Review'));
      expect(view.dom.querySelector('.cm-live-heading-1 .cm-live-syntax')).toBeNull();
      // Keyboard placement into the heading reveals its marker.
      view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
      await waitFor(() => expect(heading()).toBe('# Review'));
      expect(view.dom.querySelector('.cm-live-heading-1 .cm-live-syntax')?.textContent).toBe('#');
      // A later pointer placement hides it again; focus changes never do.
      view.dispatch({
        selection: { anchor: view.state.doc.toString().indexOf('Continue') + 1 },
        userEvent: 'select.pointer',
      });
      expect(heading()).toBe('Review');
      view.focus();
      expect(heading()).toBe('Review');
      other.focus();
      await waitFor(() => expect(heading()).toBe('Review'));
    } finally {
      other.remove();
      view.destroy();
    }
  });

  it('lets a format command reveal its hidden selection but hides it again on pointer placement', async () => {
    const doc = 'See [label](url) now.';
    const view = new EditorView({
      doc,
      extensions: [language, markdownLivePreviewExtension('test.md')],
      parent: document.body,
    });
    const from = doc.indexOf('url');
    try {
      expect(view.dom.textContent).not.toContain('](url)');
      view.dispatch({
        selection: { anchor: from, head: from + 3 },
        userEvent: 'input.format',
      });
      await waitFor(() => expect(view.dom.textContent).toContain('](url)'));
      view.dispatch({
        selection: { anchor: 0 },
        userEvent: 'select.pointer',
      });
      await waitFor(() => expect(view.dom.textContent).not.toContain('](url)'));
      expect(view.dom.textContent).toContain('label');
    } finally {
      view.destroy();
    }
  });

  it('toggles and undoes the source character behind a checkbox', () => {
    const doc = 'Intro\n\n- [ ] Verify';
    const view = new EditorView({
      doc,
      extensions: [language, history(), markdownLivePreviewExtension('test.md')],
      parent: document.body,
    });
    try {
      const checkbox = view.dom.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(checkbox?.getAttribute('aria-label')).toBe('Verify');
      checkbox?.click();
      expect(view.state.doc.toString()).toBe('Intro\n\n- [x] Verify');
      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });
});

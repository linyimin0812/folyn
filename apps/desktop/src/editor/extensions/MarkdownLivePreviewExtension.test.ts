// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { history, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { waitFor } from '@testing-library/react';
import { buildMarkdownLiveDecorations, markdownLivePreviewExtension } from './MarkdownLivePreviewExtension';

vi.mock('@/services/editorIoService', () => ({ openFile: vi.fn() }));
vi.mock('@/services/externalLinks', () => ({ openLinkByMode: vi.fn() }));
vi.mock('@/store/editorStore', () => ({ useEditorStore: { getState: () => ({ activeTabId: null }) } }));

const language = markdown({ base: markdownLanguage });

function hiddenText(state: EditorState): string[] {
  const { atoms } = buildMarkdownLiveDecorations(state, [{ from: 0, to: state.doc.length }]);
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

  it('hides formatting syntax only outside all selections', () => {
    const doc = '## Plan\n\n**first** and *second*\n\nTitle\n=====\n\nDone';
    const state = EditorState.create({
      doc,
      selection: EditorSelection.create([
        EditorSelection.cursor(doc.indexOf('Plan') + 1),
        EditorSelection.range(doc.indexOf('second'), doc.indexOf('second') + 3),
      ]),
      extensions: [language, EditorState.allowMultipleSelections.of(true)],
    });

    expect(hiddenText(state)).toEqual(['**', '**', '=====']);
    expect(state.doc.toString()).toBe(doc);
  });

  it('leaves frontmatter and unresolved link brackets in source', () => {
    const doc = '---\nlabel: **literal**\n---\n\n[missing] [known][ref]\n\n[ref]: ./one.md';
    const state = EditorState.create({ doc, extensions: language });

    expect(hiddenText(state)).toEqual(['[', '][ref]']);
  });

  // research/live-zoom-cursor-fix.md 追加六 — an active container renders as one
  // block widget, so no inline decorations may land inside it (overlapping
  // replaces); a focused container keeps the usual live styling.
  it('suppresses list markers inside an active container and restores them when focused', () => {
    const doc = 'intro\n\n:::callout\n\n- item one\n- item two\n\n:::\n\noutro';
    const active = EditorState.create({ doc, selection: EditorSelection.cursor(0), extensions: language });
    expect(hiddenText(active)).toEqual([]);

    const focused = EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.indexOf(':::callout')),
      extensions: language,
    });
    expect(hiddenText(focused)).toEqual(['- ', '- ']);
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
      view.dispatch({ selection: { anchor: doc.indexOf('Checked') } });
      await waitFor(() => expect(markers()).toEqual(['1.', '3.', '5.']));
      const lines = Array.from(view.dom.querySelectorAll('.cm-live-list-item'), (line) => line.textContent);
      expect(lines).toContain('~~2. Checked~~');
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });

  it('shows heading syntax only while its source is focused', async () => {
    const view = new EditorView({
      doc: '# Review\n\nContinue.',
      extensions: [language, markdownLivePreviewExtension('test.md')],
      parent: document.body,
    });
    const other = document.body.appendChild(document.createElement('button'));
    const heading = () => view.contentDOM.querySelector('.cm-live-heading-1')?.textContent;

    try {
      expect(heading()).toBe('Review');
      view.focus();
      await waitFor(() => expect(heading()).toBe('# Review'));
      other.focus();
      await waitFor(() => expect(heading()).toBe('Review'));
      expect(view.state.selection.main.head).toBe(0);
    } finally {
      other.remove();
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

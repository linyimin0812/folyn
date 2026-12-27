/**
 * The extension-hosted file view: mode publishing for the top bar's segment,
 * which panes a mode mounts, the split divider, and mind-map state.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement, forwardRef, useImperativeHandle } from 'react';
import { EditorView } from '@codemirror/view';

const editor = vi.hoisted(() => ({ getView: vi.fn() }));
const preview = vi.hoisted(() => ({ onHeadingClick: undefined as ((line: number) => void) | undefined }));

const handlers = vi.hoisted(() => ({
  markdown: {
    id: 'markdown',
    extensions: ['md'],
    needsFileContent: true,
    defaultMode: 'preview',
    modes: [
      { id: 'edit', kind: 'shell-editor' },
      { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
      { id: 'preview', kind: 'component', component: () => null },
    ],
  },
  csv: {
    id: 'csv',
    extensions: ['csv'],
    needsFileContent: true,
    defaultMode: 'preview',
    modes: [
      { id: 'edit', kind: 'shell-editor' },
      { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
      { id: 'preview', kind: 'component', component: () => null },
    ],
  },
}));

vi.mock('@/components/file-types/registry', () => ({
  getHandlerById: (id: string) => (handlers as Record<string, unknown>)[id],
  getSupportedModes: (handler: { modes: { id: string; hidden?: boolean }[] } | undefined) =>
    handler?.modes.filter(mode => !mode.hidden).map(mode => mode.id) ?? [],
  getMode: (handler: { modes: { id: string }[] } | undefined, id: string) =>
    handler?.modes.find(mode => mode.id === id),
  getModeComponent: (handler: { modes: { id: string; component?: unknown }[] } | undefined, id: string) =>
    handler?.modes.find(mode => mode.id === id)?.component,
}));

vi.mock('@/store/editorStore', async importOriginal => ({
  ...(await importOriginal<typeof import('@/store/editorStore')>()),
  detectFileType: (path: string) => (path.endsWith('.md') ? 'markdown' : path.endsWith('.csv') ? 'csv' : 'unsupported'),
}));

vi.mock('@/components/work-area/EditorPane', () => ({
  EditorPane: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({ getView: editor.getView }));
    return createElement('div', { 'data-testid': 'editor' });
  }),
}));

vi.mock('@/components/work-area/PreviewPane', () => ({
  PreviewPane: forwardRef((props: { onHeadingClick?: (line: number) => void }, _ref) => {
    preview.onHeadingClick = props.onHeadingClick;
    return createElement('div', { 'data-testid': 'preview' });
  }),
}));

vi.mock('@/components/work-area/OutlineSidebar', () => ({
  OutlineSidebar: () => createElement('div', { 'data-testid': 'outline' }),
}));

import { buildExtensionFileView } from './fileViewCapability';
import { useExtensionFileViewStore } from '@/store/extensionFileViewStore';
import { useEditorViewStateStore } from '@/store/editorViewState';

const FileView = buildExtensionFileView({ id: 'demo', name: 'Demo' } as never).component();

beforeEach(() => {
  editor.getView.mockReset();
  preview.onHeadingClick = undefined;
  useExtensionFileViewStore.setState({ modes: [], mode: 'preview', current: null, presenting: null });
  useEditorViewStateStore.setState({ markmapMode: false, outlineVisible: false });
});

afterEach(() => cleanup());

describe('extension file view', () => {
  it('publishes the markdown modes for the top bar and keeps a valid mode', () => {
    // The store remembers the mode across documents and extension pages.
    useExtensionFileViewStore.setState({ mode: 'edit' });
    render(createElement(FileView, { path: 'a.md', content: '# hi' }));

    expect(useExtensionFileViewStore.getState().modes).toEqual(['edit', 'split', 'preview']);
    expect(useExtensionFileViewStore.getState().mode).toBe('edit');
    expect(screen.getByTestId('editor')).toBeTruthy();
    expect(screen.queryByTestId('preview')).toBeNull();
  });

  it('mounts the reading pane in preview mode, with the outline available', () => {
    render(createElement(FileView, { path: 'a.md', content: '# hi' }));
    act(() => useExtensionFileViewStore.getState().setMode('preview'));

    expect(screen.getByTestId('preview')).toBeTruthy();
    expect(screen.queryByTestId('editor')).toBeNull();
    // The outline is the rail button's target, mounted for markdown reading.
    expect(screen.getByTestId('outline')).toBeTruthy();
  });

  it('drops markmap when the mode leaves reading, as the Vault does', () => {
    render(createElement(FileView, { path: 'a.md', content: '# hi' }));
    act(() => {
      useEditorViewStateStore.getState().setMarkmapMode(true);
      useExtensionFileViewStore.getState().setMode('preview');
    });
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
    act(() => useExtensionFileViewStore.getState().setMode('edit'));
    expect(useEditorViewStateStore.getState().markmapMode).toBe(false);
  });

  it('splits a type that declares a split mode, with a draggable divider', () => {
    render(createElement(FileView, { path: 'a.csv', content: 'a,b' }));
    act(() => useExtensionFileViewStore.getState().setMode('split'));

    expect(screen.getByTestId('editor')).toBeTruthy();
    expect(screen.getByTestId('preview')).toBeTruthy();
    expect(screen.getByRole('separator', { name: '调整预览宽度' })).toBeTruthy();
  });

  it('moves the source cursor when a preview heading is clicked in split mode', () => {
    const view = new EditorView({ doc: '# Title\n\n## Section' });
    editor.getView.mockReturnValue(view);
    useExtensionFileViewStore.setState({ mode: 'split' });
    try {
      render(createElement(FileView, { path: 'a.md', content: view.state.doc.toString() }));

      expect(preview.onHeadingClick).toBeTypeOf('function');
      act(() => preview.onHeadingClick?.(3));
      expect(view.state.selection.main.head).toBe(view.state.doc.line(3).from);
    } finally {
      view.destroy();
    }
  });

  it('falls back to a mode the document offers when the previous one does not apply', () => {
    // e.g. reading a markdown file, then opening a PDF in the same page.
    useExtensionFileViewStore.setState({ mode: 'split' });
    render(createElement(FileView, { path: 'a.pdf', content: '# hi' }));

    const { modes, mode } = useExtensionFileViewStore.getState();
    expect(modes).not.toContain('split');
    expect(mode).toBe(modes[0] ?? 'preview');
  });
});

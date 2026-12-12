/**
 * The extension-hosted file view: mode publishing for the top bar's segment,
 * which panes a mode mounts, the split divider, and the live-mode mind-map
 * hand-off. The panes themselves are mocked — their own behaviour (the rail,
 * preview zoom, outline scroll-spy) is covered by the work-area tests; what is
 * under test here is the wiring that puts them together for an extension page.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement, forwardRef } from 'react';

const handlers = vi.hoisted(() => ({
  markdown: {
    id: 'markdown',
    extensions: ['md'],
    needsFileContent: true,
    defaultMode: 'preview',
    modes: [
      { id: 'edit', kind: 'shell-editor' },
      { id: 'live', kind: 'shell-editor' },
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

const captured = vi.hoisted(() => ({ editor: undefined as any, preview: undefined as any }));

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
  EditorPane: forwardRef((props: { markdownLive?: boolean; onEnterMarkmap?: () => void }, _ref) => {
    captured.editor = props;
    return createElement('div', { 'data-testid': 'editor' });
  }),
}));

vi.mock('@/components/work-area/PreviewPane', () => ({
  PreviewPane: forwardRef((props: unknown, _ref) => {
    captured.preview = props;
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
  captured.editor = undefined;
  captured.preview = undefined;
  useExtensionFileViewStore.setState({ modes: [], mode: 'preview', current: null, presenting: null });
  useEditorViewStateStore.setState({ markmapMode: false, outlineVisible: false });
});

afterEach(() => cleanup());

describe('extension file view', () => {
  it('publishes the markdown modes for the top bar and keeps a valid mode', () => {
    // The store remembers the mode across documents and extension pages.
    useExtensionFileViewStore.setState({ mode: 'edit' });
    render(createElement(FileView, { path: 'a.md', content: '# hi' }));

    expect(useExtensionFileViewStore.getState().modes).toEqual(['edit', 'live', 'preview']);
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

  it('passes live mode to the editor and routes its mind-map button back here', () => {
    render(createElement(FileView, { path: 'a.md', content: '# hi' }));
    act(() => useExtensionFileViewStore.getState().setMode('live'));

    expect(captured.editor?.markdownLive).toBe(true);
    expect(captured.editor?.onEnterMarkmap).toBeTypeOf('function');

    act(() => captured.editor.onEnterMarkmap());
    // Mind map is a reading-view state: the flag turns on and the mode moves
    // to reading — never the Vault editor's mode, which is a different tab.
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
    expect(useExtensionFileViewStore.getState().mode).toBe('preview');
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

  it('falls back to a mode the document offers when the previous one does not apply', () => {
    // e.g. reading a markdown file, then opening a PDF in the same page.
    useExtensionFileViewStore.setState({ mode: 'live' });
    render(createElement(FileView, { path: 'a.pdf', content: '# hi' }));

    const { modes, mode } = useExtensionFileViewStore.getState();
    expect(modes).not.toContain('live');
    expect(mode).toBe(modes[0] ?? 'preview');
  });
});

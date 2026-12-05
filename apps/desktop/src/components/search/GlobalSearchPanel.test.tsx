// @vitest-environment jsdom
/**
 * GlobalSearchPanel result-click wiring: the click must (a) close the
 * panel, (b) open the clicked file via editorIoService.openFile, and (c)
 * write a path-keyed pending doc-line jump (line + match columns) for
 * WorkArea's consumer effect — NOT the legacy 100ms-delayed
 * setCursorPosition, which never scrolled a mounted editor and was never
 * consumed by preview mode (the actual bug this task fixes).
 *
 * The jump's consumption/routing is covered separately
 * (WorkArea.find.test.tsx + MarkdownPreview.doclinejump.test.tsx).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { createElement } from 'react';
import { GlobalSearchPanel } from './GlobalSearchPanel';
import { useSearchStore, type SearchResult } from '@/store/searchStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { openFile } from '@/services/editorIoService';

vi.mock('@/services/editorIoService', () => ({
  // The panel's graph only imports openFile from this module; the mock
  // keeps the click path synchronous and observable.
  openFile: vi.fn(() => Promise.resolve()),
}));

const result: SearchResult = {
  filePath: '/vault/notes/todo.md',
  fileName: 'todo.md',
  lineNumber: 7,
  lineContent: 'buy needle and thread at the market',
  matchStart: 4,
  matchEnd: 10,
};

beforeEach(() => {
  useSearchStore.setState({
    isOpen: true,
    query: 'needle',
    caseSensitive: false,
    useRegex: false,
    isSearching: false,
    results: [result],
    fileContentCache: new Map(),
    // The mount-time re-search effect would wipe the seeded results before
    // the click — neutralize it (the search pipeline is searchStore.test's
    // subject, not this wiring test's).
    performSearch: vi.fn(),
  });
  useEditorViewStateStore.setState({
    pendingDocLineJump: null,
    cursorLine: 1,
    cursorCol: 1,
    // Replace the runtime-cursor action so the legacy dead path (if it ever
    // comes back) is directly observable.
    setCursorPosition: vi.fn(),
  });
});
afterEach(cleanup);

describe('GlobalSearchPanel result click → pending doc-line jump', () => {
  it('opens the file and writes the jump slot (path + line + match columns)', async () => {
    render(createElement(GlobalSearchPanel));

    const row = document.querySelector('.gs-line-num')!.parentElement!;
    fireEvent.click(row);

    expect(vi.mocked(openFile)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openFile)).toHaveBeenCalledWith('/vault/notes/todo.md', 'todo.md');
    // The open resolves → the .then() writes the slot (microtask flush).
    await act(async () => {
      await Promise.resolve();
    });
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toEqual({
      path: '/vault/notes/todo.md',
      line: 7,
      colStart: 4,
      colEnd: 10,
    });
    // The panel closed on click.
    expect(useSearchStore.getState().isOpen).toBe(false);
  });

  it('never touches the runtime cursor (the old dead path is gone)', async () => {
    render(createElement(GlobalSearchPanel));

    fireEvent.click(document.querySelector('.gs-line-num')!.parentElement!);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // The legacy implementation setTimeout(100)-delayed a setCursorPosition
    // write; the new one must not write runtime cursor state at all.
    expect(vi.mocked(useEditorViewStateStore.getState().setCursorPosition)).not.toHaveBeenCalled();
    expect(useEditorViewStateStore.getState().cursorLine).toBe(1);
  });

  it('the latest click supersedes an earlier pending jump (single slot)', async () => {
    useEditorViewStateStore.getState().requestDocLineJump('/vault/other.md', 2);

    render(createElement(GlobalSearchPanel));
    fireEvent.click(document.querySelector('.gs-line-num')!.parentElement!);
    await act(async () => {
      await Promise.resolve();
    });

    expect(useEditorViewStateStore.getState().pendingDocLineJump?.path).toBe('/vault/notes/todo.md');
    expect(useEditorViewStateStore.getState().pendingDocLineJump?.line).toBe(7);
  });
});

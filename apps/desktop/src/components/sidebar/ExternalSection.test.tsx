// ExternalSection tests (PRD 11-28-open-external-path follow-up v3).
//
// Component-level assertions for the unified External block in the Files
// panel: folder rows + external-file MRU rows render together, the render
// filter hides files under a registered folder, a file-row click re-opens
// the ext tab, × removes the row (store state, never the tab), and the
// active tab's row carries the accdim/acc highlight. Locale is zh per
// setup; @tauri-apps plugin modules resolve to the vitest aliases.
//
// The two external stores + editorStore run REAL (seeded via setState) so
// the assertions cover the actual store wiring; only openFile (the
// editorIoService route) is mocked.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

const openFileMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/services/editorIoService', () => ({
  openFile: openFileMock,
}));

import { ExternalSection } from './ExternalSection';
import {
  useExternalFolderStore,
  __clearExternalFolderCache,
} from '@/store/externalFolderStore';
import {
  useExternalFileStore,
  __clearExternalFileCache,
} from '@/store/externalFileStore';
import { useEditorStore } from '@/store/editorStore';

function seedTab(path: string) {
  return {
    id: `ext:${path}`,
    name: path.split('/').pop()!,
    path,
    content: '',
    isDirty: false,
    fileType: 'code',
    activity: 'files',
  };
}

beforeEach(() => {
  openFileMock.mockClear();
  __clearExternalFolderCache();
  __clearExternalFileCache();
  useEditorStore.setState({ tabs: [], activeTabId: null });
});

afterEach(() => cleanup());

function seedStores(opts?: { activePath?: string }) {
  useExternalFolderStore.setState({
    folders: [
      {
        path: '/mock/docs',
        name: 'docs',
        tree: [
          { name: 'inside.md', path: '/mock/docs/inside.md', type: 'file' as const },
        ],
      },
    ],
  });
  useExternalFileStore.setState({
    files: [
      { path: '/mock/docs/inside.md', name: 'inside.md' },
      { path: '/mock/notes.md', name: 'notes.md' },
    ],
  });
  const tabs = [
    seedTab('/mock/docs/inside.md'),
    seedTab('/mock/notes.md'),
  ];
  useEditorStore.setState({
    tabs,
    activeTabId: opts?.activePath
      ? `ext:${opts.activePath}`
      : null,
  });
}

describe('ExternalSection', () => {
  it('renders the header, folder rows, and external file rows', () => {
    seedStores();
    render(<ExternalSection />);
    // Header: accent label + count chip (1 folder · 1 visible file — the
    // file under the folder is filtered out of the count).
    expect(screen.getByText('外部')).toBeTruthy();
    expect(screen.getByText('1 个文件夹')).toBeTruthy();
    expect(screen.getByText('1 个文件')).toBeTruthy();
    // Folder root row + external file row.
    expect(screen.getByTitle('/mock/docs')).toBeTruthy();
    expect(screen.getByTitle('/mock/notes.md')).toBeTruthy();
    expect(screen.getByText('notes.md')).toBeTruthy();
  });

  it('hides file rows under a registered external folder (tree already reaches them)', () => {
    seedStores();
    render(<ExternalSection />);
    expect(screen.queryByText('inside.md')).toBeNull();
    // ...but a file row that is NOT under any folder still renders.
    expect(screen.getByText('notes.md')).toBeTruthy();
  });

  it('a file hidden by the folder filter reappears when the folder is removed', () => {
    seedStores();
    const { rerender } = render(<ExternalSection />);
    expect(screen.queryByText('inside.md')).toBeNull();
    // Removing the folder (the store mutation the × button performs) makes
    // the file row reappear.
    act(() => {
      useExternalFolderStore.setState({ folders: [] });
    });
    rerender(<ExternalSection />);
    expect(screen.getByTitle('/mock/docs/inside.md')).toBeTruthy();
  });

  it('clicking a file row calls openFile with path + name (idempotent route)', () => {
    seedStores();
    render(<ExternalSection />);
    fireEvent.click(screen.getByText('notes.md'));
    expect(openFileMock).toHaveBeenCalledWith('/mock/notes.md', 'notes.md');
  });

  it('× on a file row removes it from the store (row gone; tabs untouched)', () => {
    seedStores();
    render(<ExternalSection />);
    const removeBtn = screen.getByTitle('移除外部文件');
    fireEvent.click(removeBtn);
    // Row is gone from the store AND the DOM.
    expect(
      useExternalFileStore.getState().files.map((f) => f.path),
    ).toEqual(['/mock/docs/inside.md']);
    expect(screen.queryByText('notes.md')).toBeNull();
    // The open tab is untouched (× removes the ROW only).
    expect(
      useEditorStore.getState().tabs.map((t) => t.path),
    ).toContain('/mock/notes.md');
    // openFile was never involved.
    expect(openFileMock).not.toHaveBeenCalled();
  });

  it('highlights the row of the active tab (accdim/acc classes)', () => {
    seedStores({ activePath: '/mock/notes.md' });
    render(<ExternalSection />);
    const row = screen.getByTitle('/mock/notes.md');
    expect(row.className).toContain('bg-accdim');
    expect(row.className).toContain('text-acc');
    // The non-active row stays plain.
    const other = screen.getByTitle('/mock/docs');
    expect(other.className).not.toContain('bg-accdim');
  });

  it('renders as a bg-surf band; the pinned hairlines live on the host scroll container', () => {
    seedStores();
    const { container } = render(<ExternalSection />);
    const root = container.firstChild as HTMLElement;
    expect(root.className).toContain('bg-surf');
    // The border lives on FilesPanel's non-scrolling wrapper so it stays put
    // while the list scrolls; the section itself must not draw one.
    expect(root.className).not.toContain('border-y');
    // Bottom breathing room so the last row doesn't touch the hairline.
    expect(root.className).toContain('pb-1');
    // Sticky header matches the band bg so rows scrolling inside the
    // section never show through beneath it.
    const header = screen.getByText('外部').closest('div') as HTMLElement;
    expect(header.className).toContain('bg-surf');
    expect(header.className).not.toContain('bg-panel');
  });

  it('is hidden entirely when no folders and no files are registered', () => {
    const { container } = render(<ExternalSection />);
    expect(container.firstChild).toBeNull();
  });

  it('header click collapses the section to the header only', () => {
    seedStores();
    render(<ExternalSection />);
    fireEvent.click(screen.getByText('外部'));
    // Rows hidden; header (label + counts) still visible.
    expect(screen.queryByText('notes.md')).toBeNull();
    expect(screen.queryByTitle('/mock/docs')).toBeNull();
    expect(screen.getByText('外部')).toBeTruthy();
    expect(screen.getByText('1 个文件夹')).toBeTruthy();
    // Expand back.
    fireEvent.click(screen.getByText('外部'));
    expect(screen.getByText('notes.md')).toBeTruthy();
  });
});

describe('ExternalSection — drag-to-import row sources', () => {
  it('mousedown on a folder root row calls onExternalDragStart with its path', () => {
    seedStores();
    const onExternalDragStart = vi.fn();
    render(<ExternalSection onExternalDragStart={onExternalDragStart} />);

    fireEvent.mouseDown(screen.getByTitle('/mock/docs'));

    expect(onExternalDragStart).toHaveBeenCalledTimes(1);
    expect(onExternalDragStart.mock.calls[0]![1]).toBe('/mock/docs');
    // The event object (arg 0) is whatever mousedown produced.
    expect(onExternalDragStart.mock.calls[0]![0]).toBeTruthy();
  });

  it('mousedown on an external file row calls onExternalDragStart with its path', () => {
    seedStores();
    const onExternalDragStart = vi.fn();
    render(<ExternalSection onExternalDragStart={onExternalDragStart} />);

    fireEvent.mouseDown(screen.getByTitle('/mock/notes.md'));

    expect(onExternalDragStart.mock.calls[0]![1]).toBe('/mock/notes.md');
  });

  it('mousedown on tree sub-rows (sub-dir + sub-file) calls onExternalDragStart with their paths', () => {
    useExternalFolderStore.setState({
      folders: [
        {
          path: '/mock/docs',
          name: 'docs',
          tree: [
            {
              name: 'sub',
              path: '/mock/docs/sub',
              type: 'dir' as const,
              children: [
                { name: 'deep.md', path: '/mock/docs/sub/deep.md', type: 'file' as const },
              ],
            },
            { name: 'inside.md', path: '/mock/docs/inside.md', type: 'file' as const },
          ],
        },
      ],
    });
    const onExternalDragStart = vi.fn();
    render(<ExternalSection onExternalDragStart={onExternalDragStart} />);

    // Expand the folder root → sub-rows render.
    fireEvent.click(screen.getByTitle('/mock/docs'));
    fireEvent.mouseDown(screen.getByTitle('/mock/docs/inside.md'));
    expect(onExternalDragStart.mock.calls[0]![1]).toBe('/mock/docs/inside.md');

    // Expand the sub-dir → its file row is a drag source too.
    onExternalDragStart.mockClear();
    fireEvent.click(screen.getByText('sub'));
    fireEvent.mouseDown(screen.getByTitle('/mock/docs/sub/deep.md'));
    expect(onExternalDragStart.mock.calls[0]![1]).toBe('/mock/docs/sub/deep.md');
  });

  it('row click-open still works with the drag handler wired (threshold tolerates clicks)', () => {
    seedStores();
    render(<ExternalSection onExternalDragStart={vi.fn()} />);

    fireEvent.click(screen.getByText('notes.md'));

    expect(openFileMock).toHaveBeenCalledWith('/mock/notes.md', 'notes.md');
  });
});

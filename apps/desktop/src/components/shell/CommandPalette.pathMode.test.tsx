// CommandPalette path-mode tests (PRD 11-28-open-external-path).
//
// Component-level assertions for the palette's path panel: mode swap on a
// path-shaped query, debounced status + completions rendering, ↑↓ selection,
// Tab segment completion, Enter semantics (v2: a selected row ACCEPTS into
// the query — fill, not open; nothing selected → open the typed path; no-op
// on missing), row-click accept, and backspacing back to fuzzy mode. Mock
// set mirrors commandPaletteStore.test.ts (the palette store's module graph);
// the fs / path mocks come from the vitest aliases, locale is zh per setup.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { mkdir, writeTextFile } from '@tauri-apps/plugin-fs';

const openExternalPathsMock = vi.hoisted(() => vi.fn(async () => 1));
const openFileMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/store/editorStore', () => ({
  useEditorStore: { getState: () => ({ tabs: [] }) },
}));
vi.mock('@/services/editorIoService', () => ({
  openFile: openFileMock,
  openExternalPaths: openExternalPathsMock,
}));
vi.mock('@/store/vaultStore', () => ({
  useVaultStore: { getState: () => ({ fileTree: [] }) },
}));
vi.mock('@/store/navStore', () => ({
  useNavStore: { getState: () => ({ setCurrentPage: vi.fn() }) },
}));
vi.mock('@/store/appearanceStore', () => ({
  useAppearanceStore: {
    getState: () => ({ toggleTheme: vi.fn(), enableWikiPanel: true, showAiPanel: true }),
  },
}));
vi.mock('@/store/aiStore', () => ({
  useAiStore: { getState: () => ({ setChatMode: vi.fn() }) },
}));
vi.mock('@/store/searchStore', () => ({
  useSearchStore: { getState: () => ({ openPanel: vi.fn() }) },
}));
vi.mock('@/hooks/useExport', () => ({
  exportActiveMarkdown: vi.fn(),
  exportActiveHtml: vi.fn(),
}));
vi.mock('@/services/newItemBridge', () => ({ requestNewItem: vi.fn() }));

import { CommandPalette } from './CommandPalette';
import { useCommandPaletteStore } from '@/store/commandPaletteStore';
import { DEBOUNCE_MS } from '@/hooks/usePathQuery';

// jsdom does not implement Element.scrollIntoView; polyfill before any render
// (the palette scrolls the selected row into view on keyboard navigation).
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() { /* no-op */ };
}

async function seedFs() {
  await mkdir('/mock/home/docs');
  await writeTextFile('/mock/home/docs/alpha.txt', '1');
  await writeTextFile('/mock/home/docs/beta.txt', '2');
  await writeTextFile('/mock/home/notes.md', 'n');
}

async function setup(query: string) {
  await seedFs();
  useCommandPaletteStore.getState().open();
  render(<CommandPalette />);
  const input = screen.getByPlaceholderText('搜索命令或文件…');
  fireEvent.change(input, { target: { value: query } });
  // Flush the debounce + async pipeline inside act so React state lands.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50);
  });
  return { input };
}

describe('CommandPalette path mode', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCommandPaletteStore.setState({
      isOpen: false,
      query: '',
      selectedIndex: 0,
      list: { items: [], groups: [] },
    });
    openExternalPathsMock.mockClear();
    openFileMock.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    useCommandPaletteStore.getState().close();
  });

  it('a path query swaps the body to the path panel: status + completions', async () => {
    const { input } = await setup('/mock/home/docs/');
    expect((input as HTMLInputElement).value).toBe('/mock/home/docs/');
    // Status row: ✓ folder + resolved path.
    expect(screen.getByText('文件夹')).toBeTruthy();
    expect(screen.getByText('/mock/home/docs')).toBeTruthy();
    // Completions from the parent dir.
    expect(screen.getByText('alpha.txt')).toBeTruthy();
    expect(screen.getByText('beta.txt')).toBeTruthy();
    expect(screen.getByText('路径补全')).toBeTruthy();
  });

  it('ArrowDown + Enter fills the selected completion into the query (palette stays open)', async () => {
    const { input } = await setup('/mock/home/docs/');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    // v2: Enter accepts the selected row into the query instead of opening.
    expect(useCommandPaletteStore.getState().query).toBe('/mock/home/docs/alpha.txt');
    expect((input as HTMLInputElement).value).toBe('/mock/home/docs/alpha.txt');
    expect(openExternalPathsMock).not.toHaveBeenCalled();
    expect(useCommandPaletteStore.getState().isOpen).toBe(true);
  });

  it('Enter on a folder row fills the path with a trailing separator; a second Enter opens the folder', async () => {
    const { input } = await setup('/mock/home/do');
    // '/mock/home/do' → completions from the parent: 'docs' (dir).
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useCommandPaletteStore.getState().query).toBe('/mock/home/docs/');
    expect(openExternalPathsMock).not.toHaveBeenCalled();
    expect(useCommandPaletteStore.getState().isOpen).toBe(true);
    // The query change resets the selection; the completions of the filled
    // query (the folder's contents) load next.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50);
    });
    expect(screen.getByText('alpha.txt')).toBeTruthy();
    // Second Enter — nothing selected → open the typed folder.
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {});
    expect(openExternalPathsMock).toHaveBeenCalledWith(['/mock/home/docs']);
    expect(useCommandPaletteStore.getState().isOpen).toBe(false);
  });

  it('clicking a completion row fills it into the query instead of opening', async () => {
    await setup('/mock/home/docs/');
    fireEvent.click(screen.getByText('beta.txt'));
    expect(useCommandPaletteStore.getState().query).toBe('/mock/home/docs/beta.txt');
    expect(openExternalPathsMock).not.toHaveBeenCalled();
    expect(useCommandPaletteStore.getState().isOpen).toBe(true);
  });

  it('Tab completes the first candidate into the query (dirs get a trailing separator)', async () => {
    await setup('/mock/home/no');
    const input = screen.getByPlaceholderText('搜索命令或文件…');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(useCommandPaletteStore.getState().query).toBe('/mock/home/notes.md');
    // ...and the query update resets the selection to nothing.
    expect((input as HTMLInputElement).value).toBe('/mock/home/notes.md');
  });

  it('Tab on a directory candidate appends the separator so completion chains', async () => {
    await setup('/mock/home/do');
    const input = screen.getByPlaceholderText('搜索命令或文件…');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(useCommandPaletteStore.getState().query).toBe('/mock/home/docs/');
  });

  it('Enter with no selection opens the typed path when it exists (file)', async () => {
    const { input } = await setup('/mock/home/notes.md');
    // Resolve the debounced state so the completion list is present, but the
    // selection stays at -1 (typing resets it).
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {});
    expect(openExternalPathsMock).toHaveBeenCalledWith(['/mock/home/notes.md']);
    expect(useCommandPaletteStore.getState().isOpen).toBe(false);
  });

  it('Enter on a missing path is a no-op (no open, palette stays open for a fix)', async () => {
    const { input } = await setup('/mock/home/docs/absent.txt');
    expect(screen.getByText('路径不存在')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {});
    expect(openExternalPathsMock).not.toHaveBeenCalled();
    expect(useCommandPaletteStore.getState().isOpen).toBe(true);
  });

  it('backspacing below the path prefix returns to fuzzy mode', async () => {
    const { input } = await setup('/mock/home/docs/');
    expect(screen.getByText('alpha.txt')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'doc' } });
    await act(async () => {});
    // Path panel gone; fuzzy empty-result copy shows instead (no commands,
    // no vault files in this mock graph).
    expect(screen.queryByText('alpha.txt')).toBeNull();
    expect(screen.getByText('无匹配项')).toBeTruthy();
  });

  it('Escape closes the palette from path mode', async () => {
    const { input } = await setup('/mock/home/docs/');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(useCommandPaletteStore.getState().isOpen).toBe(false);
  });
});

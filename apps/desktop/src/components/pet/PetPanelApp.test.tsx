import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { createEvent } from '@testing-library/dom';

// Mock @tauri-apps/api/window so the drag-handle handler can be asserted
// without native bindings. Mirrors the proven pattern in
// WindowControls.test.tsx. No mount-time `getCurrentWindow` call exists (the
// focus/blur auto-hide subscribes via the event API instead), so only the
// click-path accessors are stubbed. There is no window control left to
// toggle (PRD 12-11 R6), so no maximize accessor is stubbed either.
const {
  startDraggingMock,
  scaleFactorMock,
} = vi.hoisted(() => ({
  startDraggingMock: vi.fn(async () => undefined),
  scaleFactorMock: vi.fn(async () => 2),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    startDragging: startDraggingMock,
    scaleFactor: scaleFactorMock,
  }),
}));

// NOTE: there is deliberately NO `@/components/ai/AiPanel` mock here — the
// panel does not import it (chat lives only in the main window's AI panel).

import { PetPanelApp } from './PetPanelApp';
import { useExtensionStore } from '@/store/extensionStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useVaultStore } from '@/store/vaultStore';
import { usePetStore } from '@/store/petStore';
import { useExternalFolderStore } from '@/store/externalFolderStore';
import { useExternalFileStore } from '@/store/externalFileStore';
import { startExternalFilesBroadcast } from '@/store/externalFilesBroadcast';
import {
  PET_PANEL_COMPACT_HEIGHT,
  PET_PANEL_MIN_WIDTH,
  PET_PANEL_WIDTH,
} from './petPosition';

/**
 * Height/width of the LAST `pet_panel_set_size` payload, in whatever unit the
 * command received (`Size` wraps a `LogicalSize` on macOS and a `PhysicalSize`
 * elsewhere). Tests below set the work-area `scale_factor` to 1 so logical and
 * physical values coincide — the assertion is about which height the panel
 * asks for, not about the DPI conversion (which petPosition/window tests
 * cover).
 */
function lastPanelSetSize(): { width: number; height: number } | undefined {
  const call = [...invokeMock.mock.calls]
    .reverse()
    .find(([command]) => command === 'pet_panel_set_size');
  const inner = call?.[1]?.size?.size;
  return inner ? { width: inner.width, height: inner.height } : undefined;
}

// Resolve the aliased core/event mocks AFTER `vi.mock('@tauri-apps/api/window')`
// is hoisted — importing these statically before the hoisted window mock was
// what desynced Vitest's mock application and let the real `getCurrentWindow`
// (reading `window.__TAURI_INTERNALS__.metadata`) run. WindowControls.test.tsx
// avoids this by importing no Tauri module statically; we follow the same
// discipline and resolve both lazily in `beforeAll`.
let invokeMock!: import('vitest').Mock;
let emitMock!: import('vitest').Mock;
let listenMock!: import('vitest').Mock;
let eventInternals!: { getListeners(c: string): unknown; emitTo(c: string, p?: unknown): void };

beforeAll(async () => {
  const { invoke } = await import('@tauri-apps/api/core');
  invokeMock = invoke as unknown as import('vitest').Mock;
  const eventApi = await import('@tauri-apps/api/event');
  eventInternals = eventApi.__internals;
  emitMock = eventApi.emit as unknown as import('vitest').Mock;
  listenMock = eventApi.listen as unknown as import('vitest').Mock;
});

beforeEach(() => {
  invokeMock.mockClear();
  invokeMock.mockResolvedValue(undefined);
  startDraggingMock.mockClear();
  startDraggingMock.mockResolvedValue(undefined);
  scaleFactorMock.mockResolvedValue(2);
  // Known launcher state: no recents, no pins, so tile-count assertions start
  // from a deterministic empty launcher. Tests that exercise tiles set their
  // own lists explicitly.
  usePetStore.setState({ recentExtensionIds: [], pinnedExtensionIds: [] });
});

afterEach(() => {
  cleanup();
});

describe('PetPanelApp', () => {
  it('positions an extension over the pet panel before dispatching its open event', async () => {
    const { emitOpenExtensionTool } = await import('./PetPanelSearchResults');
    await emitOpenExtensionTool('example-extension');
    const placement = invokeMock.mock.calls.findIndex(([command]) => command === 'extension_tool_match_pet_panel');
    expect(placement).toBeGreaterThanOrEqual(0);
    const open = emitMock.mock.calls.findIndex(([event, payload]) =>
      event === 'pet://menu-action' && payload.extensionId === 'example-extension',
    );
    expect(open).toBeGreaterThanOrEqual(0);
    expect(invokeMock.mock.invocationCallOrder[placement]).toBeLessThan(emitMock.mock.invocationCallOrder[open]);
  });
  it('persists the panel width and never writes a height', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval');
    // 440x256 @2x — a user-resized frame (the width is the only user choice).
    let physicalSize = { width: 880, height: 340 };
    let visible = true;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_get_work_area') return { x: 0, y: 25, width: 1680, height: 1025, scale_factor: 2 };
      if (command === 'pet_window_scale') return 2;
      if (command === 'pet_panel_is_visible') return visible;
      if (command === 'pet_panel_get_size') return physicalSize;
      if (command === 'pet_panel_get_position') return { x: 100, y: 100 };
      if (command === 'pet_cursor_probe') return { window_x: 100, window_y: 100 };
    });
    usePetStore.setState({ petPanelWidth: 600 });
    try {
      render(<PetPanelApp />);
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_set_size', expect.anything()));
      const persist = intervalSpy.mock.calls.find(([, delay]) => delay === 800)?.[0];
      if (typeof persist !== 'function') throw new Error('Panel persistence timer not installed');
      await act(async () => { await persist(); });
      expect(usePetStore.getState().petPanelWidth).toBe(440);

      // A taller frame (an OS resize) still only contributes a WIDTH — the
      // height is a layout constant, so nothing records it.
      physicalSize = { width: 1000, height: 700 };
      await act(async () => { await persist(); });
      expect(usePetStore.getState().petPanelWidth).toBe(500);

      // Move the same logical window from a 2x screen to a 1x screen — the
      // logical width survives.
      scaleFactorMock.mockResolvedValue(1);
      physicalSize = { width: 500, height: PET_PANEL_COMPACT_HEIGHT };
      await act(async () => { await persist(); });
      expect(usePetStore.getState().petPanelWidth).toBe(500);

      // Hidden-window frame changes must not replace the user's choice.
      visible = false;
      physicalSize = { width: 560, height: PET_PANEL_COMPACT_HEIGHT };
      await act(async () => { await persist(); });
      expect(usePetStore.getState().petPanelWidth).toBe(500);
    } finally {
      intervalSpy.mockRestore();
    }
  });

  it('renders the launcher home by default — no chat body, uTools home layout', () => {
    usePetStore.setState({ recentExtensionIds: [] });
    const { container } = render(<PetPanelApp />);
    expect(container.querySelector('.pet-panel-compact')).toBeTruthy();
    expect(container.querySelector('.pet-panel-search-input')).toBeTruthy();
    // Big borderless field: a leading magnifier and NO trailing path hint
    // capsule (removed in PRD 12-11 R6 — typing `/` still enters path
    // mode, the pill was just noise).
    expect(container.querySelector('.pet-panel-search-mag')).toBeTruthy();
    expect(container.querySelector('.pet-panel-search-hint')).toBeNull();
    // The tab row was removed with the Inbox tab (PRD
    // 09-19-inbox-command-popup) — the inbox opens as the “Open Inbox”
    // command into the extension-tool popup, and Chat is the only chat body.
    expect(container.querySelector('.pet-panel-tabs')).toBeNull();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    // Section head + `全部扩展 ›` + the keyboard hints ON the 最近使用 head.
    // The hints used to sit in a separate footer row (PRD 12-11 R7 moved them
    // up: the footer cost 39px for one 11px line).
    expect(container.querySelector('.pet-panel-section-title')!.textContent).toBe('最近使用');
    expect(container.querySelector('.pet-panel-section-more')!.textContent).toContain('全部扩展');
    const hint = container.querySelector('.pet-panel-keys-hint')!;
    expect(hint.textContent).toContain('选择');
    // The hint lives INSIDE the 最近使用 section head, as a sibling of the
    // title inside the head's left group — not in any footer.
    expect(hint.closest('.pet-panel-section-head')).toBeTruthy();
    expect(hint.closest('.pet-panel-section-head-left')).toBeTruthy();
    expect(hint.previousElementSibling?.classList.contains('pet-panel-section-title')).toBe(true);
    // No footer container at all any more (it held only the hint).
    expect(container.querySelector('.pet-panel-compact-foot')).toBeNull();
    // No recents → the hint sits in the SAME 94px grid row (no dead space).
    expect(container.querySelector('.pet-panel-compact-hint')!.textContent).toContain(
      '最近使用的应用和扩展会出现在这里',
    );
  });

  it('opens the compact frame at 720×PET_PANEL_COMPACT_HEIGHT', async () => {
    // Logical == physical (scale 1) so the Size payload is directly comparable.
    scaleFactorMock.mockResolvedValue(1);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_get_work_area') return { x: 0, y: 25, width: 1680, height: 1025, scale_factor: 1 };
      if (command === 'pet_panel_get_position') return { x: 200, y: 200 };
      return undefined;
    });
    usePetStore.setState({ petPanelWidth: PET_PANEL_WIDTH });
    render(<PetPanelApp />);
    await waitFor(() =>
      expect(lastPanelSetSize()).toMatchObject({
        width: PET_PANEL_WIDTH,
        height: PET_PANEL_COMPACT_HEIGHT,
      }),
    );
  });

  it('restores an unset saved width as the 720 default width', async () => {
    // `petPanelWidth: -1` = first-ever open (or a legacy blob that predates
    // width persistence): the frame falls back to the default width, still at
    // the launcher's fixed height.
    scaleFactorMock.mockResolvedValue(1);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_get_work_area') return { x: 0, y: 25, width: 1680, height: 1025, scale_factor: 1 };
      if (command === 'pet_panel_get_position') return { x: 200, y: 200 };
      return undefined;
    });
    usePetStore.setState({ petPanelWidth: -1 });
    render(<PetPanelApp />);
    await waitFor(() => expect(usePetStore.getState().petPanelWidth).toBe(PET_PANEL_WIDTH));
    expect(lastPanelSetSize()).toMatchObject({
      width: PET_PANEL_WIDTH,
      height: PET_PANEL_COMPACT_HEIGHT,
    });
  });

  it('floors a saved width below the 7-column grid minimum', async () => {
    scaleFactorMock.mockResolvedValue(1);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_get_work_area') return { x: 0, y: 25, width: 1680, height: 1025, scale_factor: 1 };
      if (command === 'pet_panel_get_position') return { x: 200, y: 200 };
      return undefined;
    });
    usePetStore.setState({ petPanelWidth: 300 });
    render(<PetPanelApp />);
    await waitFor(() => expect(usePetStore.getState().petPanelWidth).toBe(PET_PANEL_MIN_WIDTH));
    expect(lastPanelSetSize()).toMatchObject({ width: PET_PANEL_MIN_WIDTH });
  });

  it('never grows past the launcher height, and has no title-bar controls', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_get_work_area') return { x: 0, y: 25, width: 1680, height: 1025, scale_factor: 1 };
      if (command === 'pet_panel_get_position') return { x: 200, y: 200 };
      return undefined;
    });
    usePetStore.setState({ petPanelWidth: 600 });
    const { container } = render(<PetPanelApp />);
    // The panel has ONE body (the launcher): no 收起 control, no embedded chat.
    expect(container.querySelectorAll('.pet-panel-ctrl')).toHaveLength(0);
    // No title bar either (PRD 12-11 R5): the search row IS the header.
    expect(container.querySelector('.pet-panel-titlebar')).toBeNull();
    expect(container.querySelector('.pet-panel-header > .pet-panel-search-row')).toBeTruthy();
    await waitFor(() => expect(lastPanelSetSize()).toMatchObject({
      width: 600,
      height: PET_PANEL_COMPACT_HEIGHT,
    }));
  });

  it('Esc precedence: clear the query, then hide', async () => {
    const { container } = render(<PetPanelApp />);
    const input = screen.getByRole('textbox');

    // 1. A non-empty query is cleared — the panel stays open.
    fireEvent.change(input, { target: { value: 'readme' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
    });
    expect((input as HTMLInputElement).value).toBe('');
    expect(container.querySelector('.pet-panel-search-results')).toBeNull();
    expect(container.querySelector('.pet-panel-compact')).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_hide');

    // 2. Launcher + empty query → Esc dismisses the panel.
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'));
  });

  it('typing in the search box replaces the body with search results', () => {
    const { container } = render(<PetPanelApp />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'readme' } });
    expect(container.querySelector('.pet-panel-search-results')).toBeTruthy();
    expect(container.querySelector('.pet-panel-compact')).toBeNull();
    // Clearing the query returns to the launcher grid.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    expect(container.querySelector('.pet-panel-compact')).toBeTruthy();
  });

  it('typing an absolute path swaps the body to the path results panel (PRD 11-28)', async () => {
    // Seed the mocked fs: /mock/home/docs/alpha.txt (homeDir mock →
    // /mock/home, so `~/…` would resolve here too).
    const { mkdir, writeTextFile } = await import('@tauri-apps/plugin-fs');
    await mkdir('/mock/home/docs');
    await writeTextFile('/mock/home/docs/alpha.txt', 'a');
    const { container } = render(<PetPanelApp />);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '/mock/home/docs/' },
    });
    // Debounced resolution + completions (200ms) — wait for the status row.
    await waitFor(
      () => expect(container.querySelector('.pet-panel-search-status')).toBeTruthy(),
      { timeout: 1500 },
    );
    expect(container.querySelector('.pet-panel-search-status')!.textContent).toContain('文件夹');
    expect(container.querySelector('.pet-panel-search-item')!.textContent).toContain('alpha.txt');
  });

  it('path mode: Tab completes a segment, Enter opens the typed path cross-window', async () => {
    const { mkdir, writeTextFile } = await import('@tauri-apps/plugin-fs');
    await mkdir('/mock/home/docs');
    await writeTextFile('/mock/home/docs/alpha.txt', 'a');
    const { container } = render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '/mock/home/docs/al' } });
    await waitFor(
      () => expect(container.querySelector('.pet-panel-search-item')).toBeTruthy(),
      { timeout: 1500 },
    );
    // Tab completes the first candidate into the search query.
    fireEvent.keyDown(input, { key: 'Tab' });
    expect((input as HTMLInputElement).value).toBe('/mock/home/docs/alpha.txt');
    // Enter opens the typed path via the pet://bubble-action cross-window
    // router (external-path target → main-window openExternalPaths).
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(
      () =>
        expect(emitMock).toHaveBeenCalledWith('pet://bubble-action', {
          type: 'navigate',
          target: { kind: 'external-path', id: '/mock/home/docs/alpha.txt' },
          source: 'pet-panel-search',
        }),
      { timeout: 1500 },
    );
  });

  it.each(['click', 'Enter'])('shows the Folyn host from search via %s', async (action) => {
    emitMock.mockClear();
    render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: action === 'click' ? ' FoLyN ' : 'folyn' } });
    const host = screen.getByRole('option', { name: 'Folyn' });
    expect(host.getAttribute('aria-selected')).toBe('true');
    if (action === 'click') fireEvent.click(host);
    else fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'));
    expect(emitMock).toHaveBeenCalledWith('pet://menu-action', { action: 'show-main' });
    expect(invokeMock).not.toHaveBeenCalledWith('pet_open_app', expect.anything());
    expect(usePetStore.getState().recentExtensionIds).toEqual([]);
  });

  it('keeps the selected result below Folyn when installed apps arrive', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_list_apps') {
        await pending;
        return [{ name: 'Folder', path: '/Applications/Folder.app' }];
      }
    });
    const { registerCommand } = await import('@/services/commandRegistry');
    const command = registerCommand({
      id: 'pet-test.folder',
      title: 'Folder command',
      category: 'action',
      run: async () => undefined,
    });
    try {
      render(<PetPanelApp />);
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'fol' } });
      expect(screen.getByRole('option', { name: 'Folyn' })).toBeTruthy();
      const option = screen.getByRole('option', { name: 'Folder command' });
      fireEvent.mouseMove(option);
      expect(option.getAttribute('aria-selected')).toBe('true');
      await act(async () => { finish(); });
      expect(await screen.findByRole('option', { name: 'Folder' })).toBeTruthy();
      expect(option.getAttribute('aria-selected')).toBe('true');
      fireEvent.change(input, { target: { value: '/fol' } });
      expect(screen.queryByRole('option', { name: 'Folyn' })).toBeNull();
    } finally {
      command.dispose();
    }
  });

  it.each(['click', 'Enter'])('opens a matching desktop application via %s', async (action) => {
    const path = '/Applications/ExampleApp.app';
    const icon = 'data:image/png;base64,iVBORw0KGgo=';
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_list_apps') return [{ name: '示例应用', path }];
      if (command === 'pet_app_icon') return icon;
    });
    render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'exampleapp' } });
    const option = await screen.findByRole('option', { name: '示例应用' });
    await waitFor(() => expect(option.querySelector('img')?.getAttribute('src')).toBe(icon));
    expect(invokeMock).toHaveBeenCalledWith('pet_app_icon', { path });
    if (action === 'click') fireEvent.click(option);
    else fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_open_app', { path }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'));

    fireEvent.change(input, { target: { value: '' } });
    const tile = await screen.findByRole('button', { name: '示例应用' });
    await waitFor(() => expect(tile.querySelector('img')?.getAttribute('src')).toBe(icon));
    expect(tile.parentElement?.querySelector('.pet-panel-tile-pin')).toBeNull();

    act(() => usePetStore.getState().recordRecentTool('builtin:inbox'));
    invokeMock.mockClear();
    if (action === 'click') fireEvent.click(tile);
    else {
      fireEvent.keyDown(input, { key: 'ArrowRight' });
      fireEvent.keyDown(input, { key: 'Enter' });
    }
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'));
    expect(invokeMock).toHaveBeenCalledWith('pet_open_app', { path });
    expect(usePetStore.getState().recentExtensionIds).toEqual([`app:${path}`, 'builtin:inbox']);
    expect(invokeMock).not.toHaveBeenCalledWith('extension_tool_match_pet_panel');
  });

  it('resolves saved apps before any search and leaves the order intact on launch failure', async () => {
    const path = String.raw`C:\Programs\Editor.lnk`;
    const ids = ['app:/missing', 'builtin:inbox', `app:${path}`];
    usePetStore.getState().hydrate({ recentExtensionIds: ids });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_list_apps') return [{ name: 'Editor', path }];
      if (command === 'pet_open_app') throw new Error('Application unavailable');
    });
    const { container } = render(<PetPanelApp />);
    const tile = await screen.findByRole('button', { name: 'Editor' });
    expect(container.querySelectorAll('.pet-panel-tile')).toHaveLength(2);
    fireEvent.click(tile);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('pet_open_app', { path });
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_hide');
    expect(usePetStore.getState().recentExtensionIds).toEqual(ids);
  });

  it('records a slow launch without closing the next search', async () => {
    const path = '/Applications/Editor.app';
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_list_apps') return [{ name: 'Editor', path }];
      if (command === 'pet_open_app') return pending;
    });
    render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'editor' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Editor' }));
    fireEvent.change(input, { target: { value: 'new search' } });
    expect(usePetStore.getState().recentExtensionIds).toEqual([]);
    await act(async () => { finish(); });
    expect(usePetStore.getState().recentExtensionIds).toEqual([`app:${path}`]);
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_hide');
  });

  it('keeps search open when the selected application cannot launch', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_list_apps') return [{ name: 'MissingApp', path: '/Applications/MissingApp.app' }];
      if (command === 'pet_open_app') throw new Error('Application unavailable');
    });
    render(<PetPanelApp />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'missingapp' } });
    fireEvent.click(await screen.findByRole('option', { name: 'MissingApp' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_hide');
    expect(usePetStore.getState().recentExtensionIds).toEqual([]);
  });

  it('search results support arrow/enter keyboard navigation', async () => {
    const { registerCommand } = await import('@/services/commandRegistry');
    const disposables = [
      registerCommand({
        id: 'pet-test.search-cmd-1',
        title: 'readme helper',
        category: 'action',
        run: async () => undefined,
      }),
      registerCommand({
        id: 'pet-test.search-cmd-2',
        title: 'readme docs',
        category: 'action',
        run: async () => undefined,
      }),
    ];
    const { container } = render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'readme' } });

    // Results take over the body while searching.
    const items = container.querySelectorAll('.pet-panel-search-item');
    expect(items.length).toBeGreaterThanOrEqual(2);
    // First result is highlighted by default.
    expect(items[0].classList.contains('is-active')).toBe(true);
    expect(items[0].getAttribute('aria-selected')).toBe('true');

    // ArrowDown moves the highlight to the next result.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(items[1].classList.contains('is-active')).toBe(true);
    expect(items[0].classList.contains('is-active')).toBe(false);

    fireEvent.mouseMove(items[0]);
    expect(items[0].getAttribute('aria-selected')).toBe('true');
    expect(items[1].getAttribute('aria-selected')).toBe('false');
    fireEvent.mouseMove(items[1]);

    // ArrowUp moves back to the first.
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(items[0].classList.contains('is-active')).toBe(true);

    // Enter activates the highlighted result (hides the panel on pick).
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'));

    for (const d of disposables) d.dispose();
  });

  // ── Close motion: user-initiated fades, blur hides instantly (PRD R4) ──
  // The panel has NO × control (PRD 12-11 R6 — uTools has no window chrome),
  // so Esc is the user-initiated dismiss path that plays the fade.
  it('Esc fades the panel out before invoking pet_panel_hide', async () => {
    const { container } = render(<PetPanelApp />);
    const root = container.querySelector('.pet-panel-root')!;
    fireEvent.keyDown(document, { key: 'Escape' });
    // 120ms fade plays first; the window is still up.
    expect(root.className).toContain('is-closing');
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_hide');
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'), {
      timeout: 1000,
    });
  });

  it('pet://panel-fade-out clears the close state for the next show', async () => {
    const { container } = render(<PetPanelApp />);
    const root = container.querySelector('.pet-panel-root')!;
    await waitFor(() =>
      expect(eventInternals.getListeners('pet://panel-fade-out')).toBeDefined(),
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(root.className).toContain('is-closing');
    await act(async () => {
      eventInternals.emitTo('pet://panel-fade-out');
    });
    expect(root.className).not.toContain('is-closing');
  });

  // ── No window controls (PRD 12-11 R6) ──
  it('renders no pin / full-screen / close controls, and no title bar', () => {
    const { container } = render(<PetPanelApp />);
    expect(container.querySelectorAll('.pet-panel-ctrl')).toHaveLength(0);
    expect(container.querySelector('.pet-panel-ctrl-close')).toBeNull();
    // The empty 24px drag strip is gone (PRD 12-11 R5) — the search row's own
    // padding is the window's drag region now.
    expect(container.querySelector('.pet-panel-titlebar')).toBeNull();
    expect(container.querySelector('.pet-panel-search-row')).toBeTruthy();
  });

  // ── Outside-click auto-hide ──
  it('blur after focus-gained hides the panel', async () => {
    render(<PetPanelApp />);
    await waitFor(() => expect(eventInternals.getListeners('tauri://blur')).toBeDefined());
    // Simulate show → focus gained, then user clicks outside → blur.
    await act(async () => {
      eventInternals.emitTo('tauri://focus');
    });
    invokeMock.mockClear();
    await act(async () => {
      eventInternals.emitTo('tauri://blur');
    });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'));
  });

  it('blur does NOT hide the panel while the refocusing guard is armed', async () => {
    render(<PetPanelApp />);
    await waitFor(() =>
      expect(eventInternals.getListeners('pet://panel-refocusing')).toBeDefined(),
    );
    await act(async () => {
      eventInternals.emitTo('tauri://focus');
      eventInternals.emitTo('pet://panel-refocusing');
    });
    invokeMock.mockClear();
    await act(async () => {
      eventInternals.emitTo('tauri://blur');
    });
    // The spurious blur from Rust's set_focus()/SetFocus(child) must not hide.
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_hide');
  });

  it('transient blur before any focus-gained does NOT hide (show-time guard)', async () => {
    render(<PetPanelApp />);
    await waitFor(() => expect(eventInternals.getListeners('tauri://blur')).toBeDefined());
    invokeMock.mockClear();
    // pet_panel_show's set_focus() can emit a spurious blur before
    // the real focus-gained — must not hide.
    await act(async () => {
      eventInternals.emitTo('tauri://blur');
    });
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_hide');
  });

  // ── Drag handle (Fix 2) ──
  it('pointerdown on the header starts a native window drag', async () => {
    render(<PetPanelApp />);
    const header = screen.getByRole('banner');
    await fireEvent.pointerDown(header, { button: 0 });
    await waitFor(() => expect(startDraggingMock).toHaveBeenCalledTimes(1));
  });

  it('pointerdown on the search row padding starts a native window drag', async () => {
    const { container } = render(<PetPanelApp />);
    const searchRow = container.querySelector('.pet-panel-search-row')!;
    expect(searchRow).toBeTruthy();
    await fireEvent.pointerDown(searchRow, { button: 0 });
    await waitFor(() => expect(startDraggingMock).toHaveBeenCalledTimes(1));
  });

  it('right-button pointerdown on the header does NOT start a drag', async () => {
    render(<PetPanelApp />);
    const header = screen.getByRole('banner');
    // jsdom lacks a PointerEvent constructor, so `button` must be stamped on
    // the synthesized Event manually — fireEvent's init is ignored for it.
    const event = createEvent.pointerDown(header, { button: 2 });
    Object.defineProperty(event, 'button', { value: 2, configurable: true });
    fireEvent(header, event);
    await Promise.resolve();
    expect(startDraggingMock).not.toHaveBeenCalled();
  });

  it('pointerdown on the search FIELD does NOT start a drag (stopPropagation)', async () => {
    render(<PetPanelApp />);
    const searchField = document.querySelector('.pet-panel-search-field')!;
    expect(searchField).toBeTruthy();
    await fireEvent.pointerDown(searchField, { button: 0 });
    await Promise.resolve();
    expect(startDraggingMock).not.toHaveBeenCalled();
  });

  // ── Show/hide fade via explicit events (decoupled from focus) ──
  // The fade-in is driven by `pet://panel-fade-in` (emitted by
  // `applyPanelFrame` AFTER the post-show re-assert) and the hide-reset by
  // `pet://panel-fade-out` (emitted by `pet_panel_hide` in Rust). The
  // component registers NO focus listeners — `tauri://focus`/blur cannot
  // affect visibility, which is exactly what keeps the file-dialog blur from
  // blanking the panel.
  it('pet://panel-fade-in event sets is-visible (drives the show fade)', async () => {
    const { container } = render(<PetPanelApp />);
    await waitFor(() => expect(eventInternals.getListeners('pet://panel-fade-in')).toBeDefined());
    const root = container.querySelector('.pet-panel-root')!;
    expect(root.className).not.toContain('is-visible');
    await act(async () => {
      eventInternals.emitTo('pet://panel-fade-in');
    });
    expect(root.className).toContain('is-visible');
  });

  it('pet://panel-fade-out event clears is-visible (hide reset)', async () => {    const { container } = render(<PetPanelApp />);
    await waitFor(() => expect(eventInternals.getListeners('pet://panel-fade-in')).toBeDefined());
    const root = container.querySelector('.pet-panel-root')!;
    await act(async () => {
      eventInternals.emitTo('pet://panel-fade-in');
    });
    expect(root.className).toContain('is-visible');
    await act(async () => {
      eventInternals.emitTo('pet://panel-fade-out');
    });
    expect(root.className).not.toContain('is-visible');
  });

  // ── Show-gate fail-safe (the 白屏 bug) ──
  // `.pet-panel-root` starts at opacity:0 and is normally revealed by
  // `pet://panel-fade-in`. If that one event is missed the window stays
  // opaque-but-empty — a blank white panel. Two independent fallbacks must
  // each be able to reveal it on their own.
  it('reveals the panel on mount when the window is already visible (missed fade-in after a reload)', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      // A webview reload while the panel is on screen: the window is up, but no
      // new `pet://panel-fade-in` will ever arrive.
      if (command === 'pet_panel_is_visible') return true;
      return undefined;
    });
    const { container } = render(<PetPanelApp />);
    const root = container.querySelector('.pet-panel-root')!;
    await waitFor(() => expect(root.className).toContain('is-visible'));
  });

  it('reveals the panel on window focus (a show that never emitted fade-in)', async () => {
    const { container } = render(<PetPanelApp />);
    const root = container.querySelector('.pet-panel-root')!;
    await waitFor(() => expect(eventInternals.getListeners('tauri://focus')).toBeDefined());
    expect(root.className).not.toContain('is-visible');
    await act(async () => {
      // No `pet://panel-fade-in` — focus alone has to reveal it.
      eventInternals.emitTo('tauri://focus');
    });
    expect(root.className).toContain('is-visible');
  });

  // ── Shortcut-summon: focus the search box ──
  // The global-shortcut path (`openPetPanelCentered` in PetApp.tsx) emits
  // `pet://panel-focus-search` after the panel is shown. The click path
  // does NOT emit it, so this is shortcut-only behavior.
  it('pet://panel-fade-in focuses the search input (both open paths type immediately)', async () => {
    render(<PetPanelApp />);
    await waitFor(() => expect(eventInternals.getListeners('pet://panel-fade-in')).toBeDefined());
    const input = screen.getByRole('textbox');
    expect(document.activeElement).not.toBe(input);
    await act(async () => {
      eventInternals.emitTo('pet://panel-fade-in');
    });
    expect(document.activeElement).toBe(input);
  });

  it('pet://panel-focus-search event focuses the search input', async () => {
    render(<PetPanelApp />);
    await waitFor(() => expect(eventInternals.getListeners('pet://panel-focus-search')).toBeDefined());
    const input = screen.getByRole('textbox');
    expect(document.activeElement).not.toBe(input);
    await act(async () => {
      eventInternals.emitTo('pet://panel-focus-search');
    });
    expect(document.activeElement).toBe(input);
  });

  describe('extension destinations', () => {
    const builtinRow = {
      entry: {
        id: 'builtin:translation',
        name: 'builtin:translation',
        version: '—',
        tier: 'sandbox' as const,
        trusted: true,
        integrity: {},
        enabled: true,
      },
      state: 'active' as const,
      builtin: true,
      nameKey: 'settings:appearance.panels.translation.label',
      descKey: 'settings:appearance.panels.translation.description',
    };

    /** Seed the extension store with ONLY the builtin row (the mount-time
     *  refresh fails benignly in jsdom — `list_extensions` returns undefined
     *  — and leaves the seeded rows intact) and remember the prior rows to
     *  restore after the test. */
    function seedBuiltinRow() {
      const prevRows = useExtensionStore.getState().rows;
      useExtensionStore.setState({ rows: [builtinRow] });
      return () => useExtensionStore.setState({ rows: prevRows });
    }

    afterEach(() => {
      // Belt-and-braces: restore both stores in case a test forgot its own
      // cleanup (appearance flag gates the rows; extension rows drive them).
      useAppearanceStore.getState().setEnableTranslationPanel(true);
      useExtensionStore.setState({ rows: [] });
    });

    it('shows two actions in one translation result with one keyboard stop', () => {
      seedBuiltinRow();
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '翻译' } });
      expect(container.querySelectorAll('[data-search-index]')).toHaveLength(1);
      const row = container.querySelector('.pet-extension-row')!;
      expect(row.textContent).toContain('双栏翻译');
      expect(row.textContent).toContain('弹窗');
      expect(row.textContent).toContain('主应用');
    });

    it('does not duplicate the translation destination as a matching panel command', async () => {
      const { registerCommand } = await import('@/services/commandRegistry');
      const disposable = registerCommand({
        id: 'panel.translation', title: 'Go to Translation', category: 'panel-mode', run: () => {},
      });
      try {
        seedBuiltinRow();
        const { container } = render(<PetPanelApp />);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'translation' } });
        expect(container.querySelectorAll('[data-search-index]')).toHaveLength(1);
        expect(container.querySelector('.pet-extension-main')).toBeTruthy();
      } finally {
        disposable.dispose();
      }
    });

    it('opens the main app directly without touching the existing tool popup', async () => {
      seedBuiltinRow();
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '翻译' } });
      fireEvent.click(container.querySelector('.pet-extension-main')!);
      await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
        action: 'open-extension-tool', extensionId: 'builtin:translation', target: 'main',
      }));
      expect(invokeMock).not.toHaveBeenCalledWith('extension_tool_match_pet_panel');
      expect(invokeMock).not.toHaveBeenCalledWith('extension_tool_adopt_frontmost');
      expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide', { restoreFocus: false });
    });

    it('clicking the row opens the floating popup in place', async () => {
      seedBuiltinRow();
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '翻译' } });
      fireEvent.click(container.querySelector('.pet-panel-search-item')!);
      await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
        action: 'open-extension-tool', extensionId: 'builtin:translation', target: 'popup',
      }));
      expect(invokeMock).toHaveBeenCalledWith('extension_tool_match_pet_panel');
      expect(invokeMock).toHaveBeenCalledWith('extension_tool_adopt_frontmost');
      expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide', { restoreFocus: false });
    });

    it('hides translation when enableTranslationPanel is false', () => {
      const restore = seedBuiltinRow();
      useAppearanceStore.getState().setEnableTranslationPanel(false);
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '翻译' } });
      expect(container.querySelectorAll('.pet-panel-search-item')).toHaveLength(0);
      expect(container.querySelector('.pet-panel-search-empty')).toBeTruthy();
      // Restore the appearance flag for the next test (also covered by the
      // afterEach belt-and-braces restore).
      useAppearanceStore.getState().setEnableTranslationPanel(true);
      restore();
    });

    it.each([
      ['MacIntel', true, false, 'main'],
      ['Win32', false, true, 'main'],
      ['MacIntel', false, false, 'popup'],
    ] as const)('routes %s Enter (meta=%s ctrl=%s) to %s', async (platform, metaKey, ctrlKey, target) => {
      const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      try {
        seedBuiltinRow();
        render(<PetPanelApp />);
        const input = screen.getByRole('textbox');
        fireEvent.change(input, { target: { value: '翻译' } });
        fireEvent.keyDown(input, { key: 'Enter', metaKey, ctrlKey });
        await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
          action: 'open-extension-tool', extensionId: 'builtin:translation', target,
        }));
      } finally {
        spy.mockRestore();
      }
    });

    it('keeps a single destination on modified Enter and advances by extension', async () => {
      useExtensionStore.setState({ rows: [builtinRow, {
        entry: { ...builtinRow.entry, id: 'notes', name: 'Notes' },
        state: 'active', openMode: 'main',
      }] });
      const { container } = render(<PetPanelApp />);
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: '/' } });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(container.querySelectorAll('.pet-extension-main')).toHaveLength(1);
      expect(container.querySelector('.pet-panel-search-item.is-active')?.textContent).toContain('Notes');
      fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
      await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
        action: 'open-extension-tool', extensionId: 'notes', target: 'main',
      }));
    });
  });

  // ── Inbox command row (PRD: 09-19-inbox-command-popup) ──
  // The Inbox tab was removed — the “Open Inbox” command is the in-panel
  // entry point. Searching 收件箱 surfaces it in the Commands group; picking
  // it routes run-command to the main window (which runs the registered
  // action.open-inbox → open_extension_tool_window builtin:inbox) and hides
  // the panel without restoring focus so the popup remains active.
  // The real command is registered by App.tsx's registerBuiltinCommands
  // (not run in tests) — seed a stand-in with the same id/title/keywords.
  describe('inbox command row', () => {
    it('searching 收件箱 surfaces the Open Inbox command row', async () => {
      const { registerCommand } = await import('@/services/commandRegistry');
      const d = registerCommand({
        id: 'action.open-inbox',
        title: 'Open Inbox',
        category: 'action',
        keywords: ['inbox', 'notifications', 'notify', '收件箱', '通知'],
        run: async () => undefined,
      });
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '收件箱' } });
      const items = container.querySelectorAll('.pet-panel-search-item');
      expect(items).toHaveLength(1);
      expect(items[0].textContent).toContain('Open Inbox');
      d.dispose();
    });

    it('picking the row emits run-command action.open-inbox and hides without restoring focus', async () => {
      const { registerCommand } = await import('@/services/commandRegistry');
      const d = registerCommand({
        id: 'action.open-inbox',
        title: 'Open Inbox',
        category: 'action',
        keywords: ['inbox', 'notifications', 'notify', '收件箱', '通知'],
        run: async () => undefined,
      });
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '收件箱' } });
      await fireEvent.click(container.querySelectorAll('.pet-panel-search-item')[0]);
      await waitFor(() =>
        expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
          action: 'run-command',
          commandId: 'action.open-inbox',
        }),
      );
      // The inbox command follows the same in-place replacement path.
      expect(invokeMock).toHaveBeenCalledWith('extension_tool_match_pet_panel');
      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide', { restoreFocus: false }),
      );
      d.dispose();
    });
  });

  // ── All-file-types search (PRD: 09-19-pet-search-all-files) ──
  // The Files group lists EVERY vault file, not just .md — the tree already
  // carries all types; picking a non-markdown row routes through the same
  // pet://bubble-action jump (editorIoService.openFile handles any type).
  describe('all file types search', () => {
    const prevTree = useVaultStore.getState().fileTree;

    afterEach(() => {
      useVaultStore.setState({ fileTree: prevTree });
    });

    it('matches non-markdown files (png/csv) with per-type icons', () => {
      useVaultStore.setState({
        fileTree: [
          { path: 'assets', name: 'assets', type: 'dir', children: [
            { path: 'assets/logo.png', name: 'logo.png', type: 'file' },
            { path: 'assets/data.csv', name: 'data.csv', type: 'file' },
          ] },
          { path: 'readme.md', name: 'readme.md', type: 'file' },
        ],
      });
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'assets/' } });
      const items = container.querySelectorAll('.pet-panel-search-item');
      // Both non-markdown files surface (logo.png + data.csv).
      expect(items).toHaveLength(2);
      expect(items[0].textContent).toContain('logo.png');
      expect(items[1].textContent).toContain('data.csv');
      // Per-type icons (FileIcon) instead of the old hardcoded markdown
      // one: each row renders an icon (ThemeIcon = <img> with the svg data
      // URI; distinct types map to distinct icon files, e.g. image vs
      // spreadsheet).
      const imgs = items[0].querySelectorAll('img');
      expect(imgs.length).toBeGreaterThanOrEqual(1);
      expect(items[1].querySelector('img')).toBeTruthy();
      expect(items[0].querySelector('img')!.getAttribute('src'))
        .not.toBe(items[1].querySelector('img')!.getAttribute('src'));
    });

    it('clicking a non-markdown file emits the same navigate jump', async () => {
      useVaultStore.setState({
        fileTree: [
          { path: 'assets', name: 'assets', type: 'dir', children: [
            { path: 'assets/logo.png', name: 'logo.png', type: 'file' },
          ] },
        ],
      });
      const { container } = render(<PetPanelApp />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'logo' } });
      await fireEvent.click(container.querySelectorAll('.pet-panel-search-item')[0]);
      await waitFor(() =>
        expect(emitMock).toHaveBeenCalledWith('pet://bubble-action', {
          type: 'navigate',
          target: { kind: 'file', id: 'assets/logo.png' },
          source: 'pet-panel-search',
        }),
      );
    });
  });
});

// ── compact launcher tile grids (PRD 12-11-pet-panel-utools-look +
//    12-11-pet-panel-pinned-extensions) ──
// The compact launcher is a uTools-style home: a 「最近使用」section head carrying
// the keyboard hints and 「全部扩展 ›」, ONE row of up to 7 icon tiles (34px icon
// + 12px label), then a 「已固定」section head and ONE row of up to 7 pinned
// tiles — no footer row (PRD 12-11 R7 moved the hints onto the section head).
// Tiles re-open a tool through the same
// open-extension-tool path as a picked search row; the grid cursor is the
// panel's own keyboard model (is-selected), independent of DOM focus.
// The pin is a SIBLING of the tile button inside `.pet-panel-tile-wrap` (HTML
// forbids nested buttons), so `.pet-panel-tile` still selects one button per
// tile — the pin is `.pet-panel-tile-pin`.
describe('compact launcher tile grid', () => {
  const prevRecents = usePetStore.getState().recentExtensionIds;
  const prevPinned = usePetStore.getState().pinnedExtensionIds;
  const prevRows = useExtensionStore.getState().rows;
  const prevTree = useVaultStore.getState().fileTree;

  const builtinTranslationRow = {
    entry: {
      id: 'builtin:translation',
      name: 'builtin:translation',
      version: '—',
      tier: 'sandbox' as const,
      trusted: true,
      integrity: {},
      enabled: true,
    },
    state: 'active' as const,
    builtin: true,
    nameKey: 'settings:appearance.panels.translation.label',
  };
  const extRow = (id: string, name: string) => ({
    entry: {
      id,
      name,
      version: '1.0.0',
      tier: 'sandbox' as const,
      trusted: true,
      integrity: {},
      enabled: true,
    },
    state: 'active' as const,
  });

  afterEach(() => {
    usePetStore.setState({ recentExtensionIds: prevRecents, pinnedExtensionIds: prevPinned });
    useExtensionStore.setState({ rows: prevRows });
    useVaultStore.setState({ fileTree: prevTree });
  });

  it('renders the section head + one tile per recent tool', () => {
    usePetStore.setState({
      recentExtensionIds: ['builtin:translation', 'builtin:inbox'],
      pinnedExtensionIds: [],
    });
    useExtensionStore.setState({ rows: [builtinTranslationRow] });
    const { container } = render(<PetPanelApp />);
    expect(container.querySelector('.pet-panel-section-title')?.textContent).toBe('最近使用');
    const tiles = container.querySelectorAll('.pet-panel-tile');
    expect(tiles).toHaveLength(2);
    // builtin:translation resolves its name from the row's nameKey;
    // builtin:inbox (no row) falls back to the static recentsInbox label.
    expect(tiles[0].textContent).toContain('翻译');
    expect(tiles[1].textContent).toContain('收件箱');
    expect(container.querySelector('.pet-panel-tile-grid')?.getAttribute('role')).toBe('group');
    // The first tile is the grid cursor by default.
    expect(tiles[0].classList.contains('is-selected')).toBe(true);
    // No recents hint when there is something to show — the only hint left is
    // the 已固定 section's (empty) teach-the-affordance line.
    expect(container.querySelectorAll('.pet-panel-tile-grid.is-empty')).toHaveLength(1);
    expect(container.querySelector('.pet-panel-tile-grid.is-empty .pet-panel-compact-hint')!.textContent)
      .toContain('悬停图标可把扩展固定到这里');
  });

  it('caps the grid at one row of 7 tiles (older entries go through 全部扩展)', () => {
    const ids = Array.from({ length: 10 }, (_, i) => `ext-${i}`);
    usePetStore.setState({ recentExtensionIds: ids, pinnedExtensionIds: [] });
    useExtensionStore.setState({ rows: ids.map((id) => extRow(id, id.toUpperCase())) });
    const { container } = render(<PetPanelApp />);
    expect(container.querySelectorAll('.pet-panel-tile')).toHaveLength(7);
  });

  it('skips disabled third-party extensions (their open command is unregistered)', () => {
    usePetStore.setState({ recentExtensionIds: ['carousel', 'builtin:inbox'], pinnedExtensionIds: [] });
    useExtensionStore.setState({
      rows: [
        {
          ...extRow('carousel', 'Carousel'),
          entry: { ...extRow('carousel', 'Carousel').entry, enabled: false },
        },
      ],
    });
    const { container } = render(<PetPanelApp />);
    const tiles = container.querySelectorAll('.pet-panel-tile');
    expect(tiles).toHaveLength(1);
    expect(tiles[0].textContent).toContain('收件箱');
  });

  it('renders the real extension icon, falling back to a letter block', () => {
    usePetStore.setState({ recentExtensionIds: ['json', 'builtin:inbox'], pinnedExtensionIds: [] });
    useExtensionStore.setState({
      rows: [extRow('json', 'Json')],
    });
    const { container } = render(<PetPanelApp />);
    const tiles = Array.from(container.querySelectorAll('.pet-panel-tile'));
    // No icon declared on the row → first-letter block (tinted by a stable
    // hash of the id, hence an inline background).
    const letterBlock = tiles[0].querySelector('.pet-panel-tile-icon.is-block') as HTMLElement;
    expect(letterBlock).toBeTruthy();
    // jsdom normalizes the inline colour to rgb(...) — just assert a tint is set.
    expect(letterBlock.style.background).toMatch(/rgb|hsl/);
    expect(letterBlock.textContent).toBe('J');
    // builtin:inbox (tool popup, no row) uses the static fallback glyph.
    const inboxBlock = tiles[1].querySelector('.pet-panel-tile-icon.is-block') as HTMLElement;
    expect(inboxBlock.querySelector('svg.lucide-inbox')).toBeTruthy();
  });

  it.each(['recent', 'pinned'])('opens a %s dual-mode tile in main on modified click', async (section) => {
    useExtensionStore.setState({ rows: [{ ...extRow('demo', 'Demo'), openMode: 'both' }] });
    usePetStore.setState({
      recentExtensionIds: section === 'recent' ? ['demo'] : [],
      pinnedExtensionIds: section === 'pinned' ? ['demo'] : [],
    });
    const { container } = render(<PetPanelApp />);
    fireEvent.click(container.querySelector('.pet-panel-tile')!, { ctrlKey: true, metaKey: true });
    await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
      action: 'open-extension-tool', extensionId: 'demo', target: 'main',
    }));
    expect(invokeMock).not.toHaveBeenCalledWith('extension_tool_adopt_frontmost');
  });

  it('modified Enter opens a pinned dual-mode tile in main, but leaves inbox popup-only', async () => {
    useExtensionStore.setState({ rows: [builtinTranslationRow] });
    usePetStore.setState({
      recentExtensionIds: ['builtin:inbox'],
      pinnedExtensionIds: ['builtin:translation'],
    });
    render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    const keys = { key: 'Enter', ctrlKey: true, metaKey: true };
    fireEvent.keyDown(input, keys);
    await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
      action: 'open-extension-tool', extensionId: 'builtin:inbox', target: 'popup',
    }));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, keys);
    await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
      action: 'open-extension-tool', extensionId: 'builtin:translation', target: 'main',
    }));
  });

  it('clicking a tile opens the tool and hides without restoring focus (after the close fade)', async () => {
    usePetStore.setState({
      recentExtensionIds: ['builtin:translation', 'builtin:inbox'],
      pinnedExtensionIds: [],
    });
    const { container } = render(<PetPanelApp />);
    const root = container.querySelector('.pet-panel-root')!;
    const tiles = container.querySelectorAll<HTMLButtonElement>('.pet-panel-tile');
    emitMock.mockClear();
    fireEvent.click(tiles[1]);
    // The user-initiated close animation plays first — the window is NOT
    // hidden yet, and the open event has not been dispatched.
    expect(root.className).toContain('is-closing');
    expect(emitMock).not.toHaveBeenCalledWith('pet://menu-action', expect.anything());
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
        action: 'open-extension-tool',
        extensionId: 'builtin:inbox',
        target: 'popup',
      }),
    );
    // Same in-place replacement as the old chips: place over the panel, then
    // hide without restoring focus so the popup stays key.
    expect(invokeMock).toHaveBeenCalledWith('extension_tool_match_pet_panel');
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide', { restoreFocus: false }),
    );
  });

  it('shares one selection across pointer moves, pinned duplicates and arrow keys', async () => {
    usePetStore.setState({ recentExtensionIds: ['db', 'mira'], pinnedExtensionIds: ['mira', 'json'] });
    useExtensionStore.setState({
      rows: [extRow('db', '数据库'), extRow('mira', 'Mira'), extRow('json', 'JSON')],
    });
    const { container } = render(<PetPanelApp />);
    const input = container.querySelector<HTMLInputElement>('.pet-panel-search-input')!;
    const tiles = container.querySelectorAll('.pet-panel-tile');
    const selected = () => Array.from(container.querySelectorAll('.pet-panel-tile.is-selected'));
    input.focus();
    expect(selected()).toEqual([tiles[0]]);
    fireEvent.mouseMove(tiles[1].querySelector('.pet-panel-tile-icon')!);
    expect(selected()).toEqual([tiles[1]]);
    fireEvent.mouseMove(tiles[2]);
    expect(selected()).toEqual([tiles[2]]);
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(selected()).toEqual([tiles[3]]);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
      action: 'open-extension-tool',
      extensionId: 'json',
    }));
  });

  it('arrow keys move inside a row, ↑↓ switch rows, Enter opens the selected tile', async () => {
    usePetStore.setState({
      recentExtensionIds: ['a', 'b', 'c'],
      pinnedExtensionIds: ['p'],
    });
    useExtensionStore.setState({
      rows: [
        extRow('a', 'Alpha'),
        extRow('b', 'Beta'),
        extRow('c', 'Gamma'),
        extRow('p', 'Pinned'),
      ],
    });
    const { container } = render(<PetPanelApp />);
    // Tile order in the DOM is 最近使用 row, then 已固定 row.
    const tiles = () => Array.from(container.querySelectorAll('.pet-panel-tile'));
    const selected = () => tiles().findIndex((t) => t.classList.contains('is-selected'));
    expect(tiles()).toHaveLength(4);
    expect(selected()).toBe(0);

    // ←/→ clamp inside the current (最近使用) row — ↑↓ are the row switch, so
    // hitting the right edge must NOT wrap to the 已固定 row above/below.
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(selected()).toBe(1);
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(selected()).toBe(2);
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(selected()).toBe(2); // clamped at the last tile of the row
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    expect(selected()).toBe(1);

    // ↓ switches to the 已固定 row and clamps the column to its length (1
    // tile → column 0). ↑ goes back and clamps into the recents row.
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(selected()).toBe(3);
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(selected()).toBe(3); // last row — no row below
    // ↑ returns to 最近使用; the column was clamped to 0 on the 1-tile row, so
    // the cursor lands on the first tile of that row (column 0), NOT on the
    // column it came from before the clamp.
    fireEvent.keyDown(document, { key: 'ArrowUp' });
    expect(selected()).toBe(0);
    fireEvent.keyDown(document, { key: 'ArrowUp' });
    expect(selected()).toBe(0); // first row — no row above

    // ↵ opens the highlighted tile of whichever row the cursor is on.
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(selected()).toBe(1);
    fireEvent.keyDown(document, { key: 'Enter' });
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
        action: 'open-extension-tool',
        extensionId: 'b',
      }),
    );
    emitMock.mockClear();
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'Enter' });
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
        action: 'open-extension-tool',
        extensionId: 'p',
      }),
    );
  });

  it('keeps the grid cursor in range when the recents list shrinks under it', () => {
    usePetStore.setState({ recentExtensionIds: ['a', 'b', 'c'], pinnedExtensionIds: [] });
    useExtensionStore.setState({
      rows: [extRow('a', 'Alpha'), extRow('b', 'Beta'), extRow('c', 'Gamma')],
    });
    const { container } = render(<PetPanelApp />);
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(
      container.querySelectorAll('.pet-panel-tile')[2].classList.contains('is-selected'),
    ).toBe(true);
    // A disable / uninstall while the panel is open drops tiles from the MRU
    // list; the cursor must not point past the end (Enter would open nothing).
    act(() => {
      usePetStore.setState({ recentExtensionIds: ['a'] });
    });
    const tiles = container.querySelectorAll('.pet-panel-tile');
    expect(tiles).toHaveLength(1);
    expect(tiles[0].classList.contains('is-selected')).toBe(true);
  });

  it('Enter on a focused control inside the launcher belongs to that control', async () => {
    usePetStore.setState({ recentExtensionIds: ['a'], pinnedExtensionIds: [] });
    useExtensionStore.setState({ rows: [extRow('a', 'Alpha')] });
    const { container } = render(<PetPanelApp />);
    emitMock.mockClear();
    const more = container.querySelector<HTMLButtonElement>('.pet-panel-section-more')!;
    // Tab-focused control → the grid must NOT hijack ⏎ and open the selected
    // tile; the button's own activation (native click in a real browser) wins.
    fireEvent.keyDown(more, { key: 'Enter' });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalledWith('pet://menu-action', expect.anything());
  });

  it('Enter during IME composition never opens a tile', async () => {
    usePetStore.setState({ recentExtensionIds: ['a'], pinnedExtensionIds: [] });
    useExtensionStore.setState({ rows: [extRow('a', 'Alpha')] });
    render(<PetPanelApp />);
    emitMock.mockClear();
    fireEvent.keyDown(document, { key: 'Enter', isComposing: true });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalledWith('pet://menu-action', expect.anything());
  });

  it('arrow keys belong to the results list while a query is typed, and clearing it resets the cursor', () => {
    usePetStore.setState({ recentExtensionIds: ['a', 'b'], pinnedExtensionIds: [] });
    useExtensionStore.setState({ rows: [extRow('a', 'Alpha'), extRow('b', 'Beta')] });
    const { container } = render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    // Move the grid cursor off the first tile while the launcher is showing.
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(container.querySelectorAll('.pet-panel-tile')[1].classList.contains('is-selected')).toBe(true);
    // While a query is typed the grid is unmounted and the arrows drive the
    // results list instead (no tile selection to move).
    fireEvent.change(input, { target: { value: 'alpha' } });
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(container.querySelector('.pet-panel-tile')).toBeNull();
    // Clearing the query returns to the grid with the cursor back on tile 0.
    fireEvent.change(input, { target: { value: '' } });
    expect(container.querySelectorAll('.pet-panel-tile')[0].classList.contains('is-selected')).toBe(true);
  });

  it('「全部扩展 ›」 sets the query to `/` (the existing extension browse mode)', () => {
    usePetStore.setState({ recentExtensionIds: [], pinnedExtensionIds: [] });
    useVaultStore.setState({ fileTree: [] });
    useExtensionStore.setState({ rows: [{ ...extRow('carousel', 'Carousel'), openMode: 'popup' }] });
    const { container } = render(<PetPanelApp />);
    fireEvent.click(container.querySelector('.pet-panel-section-more')!);
    // The search box drives the body: a bare `/` lists launchable extensions and the
    // tile grid is gone.
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('/');
    expect(container.querySelector('.pet-panel-compact')).toBeNull();
    expect(container.querySelector('.pet-panel-search-item')?.textContent).toContain('Carousel');
    // Esc clears the query and returns to the tiles (the grid cursor resets).
    fireEvent.keyDown(document, { key: 'Escape' });
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
    expect(container.querySelector('.pet-panel-tile-grid')).toBeTruthy();
  });

  it('shows the hint (in the same frame) when there are no recents', () => {
    usePetStore.setState({ recentExtensionIds: [], pinnedExtensionIds: [] });
    const { container } = render(<PetPanelApp />);
    expect(container.querySelector('.pet-panel-tile')).toBeNull();
    // BOTH sections are empty, so both grids keep their row height and show
    // their own hint (the panel must not shrink or jump between states).
    const emptyGrids = container.querySelectorAll('.pet-panel-tile-grid.is-empty');
    expect(emptyGrids).toHaveLength(2);
    expect(emptyGrids[0].querySelector('.pet-panel-compact-hint')!.textContent).toContain(
      '最近使用的应用和扩展会出现在这里',
    );
    expect(emptyGrids[1].querySelector('.pet-panel-compact-hint')!.textContent).toContain(
      '悬停图标可把扩展固定到这里',
    );
  });

  // ── 已固定 section (PRD 12-11-pet-panel-pinned-extensions) ──
  it('renders the 已固定 section head + one tile per pinned tool', () => {
    usePetStore.setState({
      recentExtensionIds: ['builtin:inbox'],
      pinnedExtensionIds: ['builtin:translation', 'carousel'],
    });
    useExtensionStore.setState({ rows: [builtinTranslationRow, extRow('carousel', 'Carousel')] });
    const { container } = render(<PetPanelApp />);
    const titles = Array.from(container.querySelectorAll('.pet-panel-section-title')).map(
      (el) => el.textContent,
    );
    // The pinned section head exists even though the recents head is the first.
    expect(titles).toEqual(['最近使用', '已固定']);
    const grids = container.querySelectorAll('.pet-panel-tile-grid');
    // Grid order: 最近使用, then 已固定.
    expect(grids).toHaveLength(2);
    const pinnedGrid = grids[1];
    expect(pinnedGrid.getAttribute('role')).toBe('group');
    expect(pinnedGrid.getAttribute('aria-label')).toBe('已固定');
    const pinnedTiles = pinnedGrid.querySelectorAll('.pet-panel-tile');
    expect(pinnedTiles).toHaveLength(2);
    expect(pinnedTiles[0].textContent).toContain('翻译');
    expect(pinnedTiles[1].textContent).toContain('Carousel');
    // Pinned tiles carry the `is-pinned` state class (accent colour + filled
    // glyph). The pin itself is NOT always visible: like every other pin it
    // only appears on wrapper hover / focus-within (PRD 12-11 R6). That is a
    // CSS cascade rule jsdom does not evaluate, so the assertion is on the
    // state class rather than on computed opacity.
    expect(pinnedGrid.querySelectorAll('.pet-panel-tile-pin.is-pinned')).toHaveLength(2);
    // The recents tile of a pinned tool also shows the pinned state, so pinning
    // from 最近使用 lights up immediately.
    expect(
      container.querySelector('.pet-panel-tile-grid .pet-panel-tile-pin.is-pinned'),
    ).toBeTruthy();
  });

  it('filters unresolvable pinned tools out of the grid but keeps them stored', () => {
    usePetStore.setState({
      recentExtensionIds: [],
      pinnedExtensionIds: ['carousel', 'builtin:inbox'],
    });
    useExtensionStore.setState({
      rows: [
        {
          ...extRow('carousel', 'Carousel'),
          entry: { ...extRow('carousel', 'Carousel').entry, enabled: false },
        },
      ],
    });
    const { container } = render(<PetPanelApp />);
    const pinnedGrid = container.querySelectorAll('.pet-panel-tile-grid')[1];
    const tiles = pinnedGrid.querySelectorAll('.pet-panel-tile');
    // The disabled third-party extension is skipped for display…
    expect(tiles).toHaveLength(1);
    expect(tiles[0].textContent).toContain('收件箱');
    // …but the persisted pin survives, so re-enabling restores its slot.
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['carousel', 'builtin:inbox']);
  });

  it('clicking a pin toggles the pinned list and never opens the tool', async () => {
    usePetStore.setState({ recentExtensionIds: ['a'], pinnedExtensionIds: [] });
    useExtensionStore.setState({ rows: [extRow('a', 'Alpha')] });
    const { container } = render(<PetPanelApp />);
    emitMock.mockClear();
    const pin = container.querySelector<HTMLButtonElement>('.pet-panel-tile-pin')!;
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pin);
    // Pinned, and the close/or open hand-off never ran.
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['a']);
    expect(container.querySelector('.pet-panel-root')!.className).not.toContain('is-closing');
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalledWith('pet://menu-action', expect.anything());
    // Clicking the (now filled) pin again unpins.
    fireEvent.click(container.querySelector<HTMLButtonElement>('.pet-panel-tile-pin')!);
    expect(usePetStore.getState().pinnedExtensionIds).toEqual([]);
  });

  it('Enter on a focused pin toggles the pin instead of opening the tile', async () => {
    usePetStore.setState({ recentExtensionIds: ['a'], pinnedExtensionIds: [] });
    useExtensionStore.setState({ rows: [extRow('a', 'Alpha')] });
    const { container } = render(<PetPanelApp />);
    emitMock.mockClear();
    const pin = container.querySelector<HTMLButtonElement>('.pet-panel-tile-pin')!;
    // The native activation of a focused button is what should run — the grid
    // keyboard must not hijack ↵ (existing `target.closest('button')` guard).
    fireEvent.click(pin);
    fireEvent.keyDown(pin, { key: 'Enter' });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalledWith('pet://menu-action', expect.anything());
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['a']);
  });

  it('hides the pin on unpinned tiles once the 已固定 row is full', () => {
    const pinnedIds = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
    usePetStore.setState({ recentExtensionIds: ['a'], pinnedExtensionIds: pinnedIds });
    useExtensionStore.setState({
      rows: [extRow('a', 'Alpha'), ...pinnedIds.map((id) => extRow(id, id))],
    });
    const { container } = render(<PetPanelApp />);
    const recentsGrid = container.querySelectorAll('.pet-panel-tile-grid')[0];
    // The unpinned recents tile gets no pin at all (hidden, not disabled-dead)…
    expect(recentsGrid.querySelectorAll('.pet-panel-tile-pin')).toHaveLength(0);
    // …while every pinned tile keeps its unpin control.
    const pinnedGrid = container.querySelectorAll('.pet-panel-tile-grid')[1];
    expect(pinnedGrid.querySelectorAll('.pet-panel-tile-pin.is-pinned')).toHaveLength(7);
  });
});

// ── `/` extension browse mode (PRD: 09-19-pet-search-recents follow-up) ──
// A bare `/` lists launchable extensions while files /
// commands keep their normal whole-query substring matching — a bare `/`
// still matches every file inside a directory (its path contains `/`), so
// the scrollable mixed extensions+files list stays (user-confirmed behavior).
// `/xyz` filters extensions by `xyz`; files match the FULL query (`/xyz` in
// name/path — e.g. `assets/logo.png` matches `/logo`).
describe('search `/` extension browse mode', () => {
  const prevRows = useExtensionStore.getState().rows;
  const prevTree = useVaultStore.getState().fileTree;

  const extRow = (id: string, name: string, description?: string) => ({
    entry: {
      id,
      name,
      version: '1.0.0',
      tier: 'sandbox' as const,
      trusted: true,
      integrity: {},
      enabled: true,
    },
    state: 'active' as const,
    openMode: 'popup' as const,
    description,
  });

  afterEach(() => {
    useExtensionStore.setState({ rows: prevRows });
    useVaultStore.setState({ fileTree: prevTree });
    useAppearanceStore.getState().setEnableTranslationPanel(true);
  });

  it('prioritizes extensions over Folyn and installed apps for display and Enter', async () => {
    emitMock.mockClear();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'pet_list_apps') return [{ name: 'Folder', path: '/Applications/Folder.app' }];
    });
    useExtensionStore.setState({ rows: [extRow('fold', 'Fold'), extRow('follow', 'Follow')] });
    render(<PetPanelApp />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'fol' } });
    expect(screen.getByRole('option', { selected: true }).textContent).toContain('Fold');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    await screen.findByRole('option', { name: 'Folder' });
    const options = screen.getAllByRole('option');
    expect(options.slice(0, 4).map((row) => row.querySelector('.pet-panel-search-item-title')?.textContent))
      .toEqual(['Fold', 'Follow', 'Folyn', 'Folder']);
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
      action: 'open-extension-tool', extensionId: 'follow', target: 'popup',
    }));
  });

  it.each(['github', '/github', '/'])('hides extensions without a page or popup for "%s"', (value) => {
    useExtensionStore.setState({
      rows: [
        { ...extRow('github-collector', 'GitHub Collector'), openMode: undefined },
        extRow('github-viewer', 'GitHub Viewer'),
      ],
    });
    const { container } = render(<PetPanelApp />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value } });
    const rows = container.querySelectorAll('.pet-extension-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('GitHub Viewer');
  });

  it('bare `/` lists launchable extensions and directory files (mixed list)', () => {
    useVaultStore.setState({
      fileTree: [
        { path: 'assets', name: 'assets', type: 'dir', children: [
          { path: 'assets/logo.png', name: 'logo.png', type: 'file' },
        ] },
        { path: 'readme.md', name: 'readme.md', type: 'file' },
      ],
    });
    useExtensionStore.setState({
      rows: [extRow('carousel', 'Carousel'), extRow('dbml', 'DBML'), extRow('store', 'Store')],
    });
    const { container } = render(<PetPanelApp />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/' } });
    const items = container.querySelectorAll('.pet-panel-search-item');
    // 3 extension rows + the directory file (its path contains `/`).
    expect(items).toHaveLength(4);
    expect(items[0].textContent).toContain('Carousel');
    expect(container.textContent).toContain('logo.png');
    // Root-level files (no `/` in name or path) don't match a bare `/`.
    expect(container.textContent).not.toContain('readme.md');
  });

  it('`/xyz` filters extensions by xyz; files match the full query', () => {
    useVaultStore.setState({
      fileTree: [
        { path: 'assets', name: 'assets', type: 'dir', children: [
          { path: 'assets/car.png', name: 'car.png', type: 'file' },
        ] },
        { path: 'carousel-notes.md', name: 'carousel-notes.md', type: 'file' },
      ],
    });
    useExtensionStore.setState({
      rows: [extRow('carousel', 'Carousel'), extRow('dbml', 'DBML')],
    });
    const { container } = render(<PetPanelApp />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/car' } });
    const items = container.querySelectorAll('.pet-panel-search-item');
    // Carousel (extension filter `car`) + `assets/car.png` (its path
    // contains the literal `/car`). `carousel-notes.md` matches `car` but
    // NOT the full query `/car` — it stays hidden.
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('Carousel');
    expect(container.textContent).toContain('car.png');
    expect(container.textContent).not.toContain('carousel-notes.md');
  });

  it('`/` respects the translation panel gate (row hidden when disabled)', () => {
    useAppearanceStore.getState().setEnableTranslationPanel(false);
    useExtensionStore.setState({
      rows: [
        {
          entry: {
            id: 'builtin:translation',
            name: 'builtin:translation',
            version: '—',
            tier: 'sandbox' as const,
            trusted: true,
            integrity: {},
            enabled: true,
          },
          state: 'active' as const,
          builtin: true,
          nameKey: 'settings:appearance.panels.translation.label',
          descKey: 'settings:appearance.panels.translation.description',
        },
        extRow('carousel', 'Carousel'),
      ],
    });
    const { container } = render(<PetPanelApp />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/' } });
    // The gated translation row is absent;
    // only carousel remains.
    const items = container.querySelectorAll('.pet-panel-search-item');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('Carousel');
  });

  it('a mid-string slash is NOT browse mode (normal substring matching)', () => {
    useVaultStore.setState({
      fileTree: [{ path: 'notes/readme.md', name: 'readme.md', type: 'file' }],
    });
    const { container } = render(<PetPanelApp />);
    // `翻译/` — trailing slash, not a leading one: normal matching (nothing
    // contains that literal string) → empty results.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '翻译/' } });
    expect(container.querySelectorAll('.pet-panel-search-item')).toHaveLength(0);
    expect(container.querySelector('.pet-panel-search-empty')).toBeTruthy();
  });
});

// ── External files search group (PRD 12-09-pet-search-external-files) ──
// The panel search's「外部文件」 group lists pinned external-folder trees +
// MRU external files (deduped — MRU rows under a pinned folder are filtered
// because the folder tree already reaches them). The state arrives via the
// `pet://external-files-updated` mirror (main-window
// startExternalFilesBroadcast pushes it; the panel requests the snapshot it
// missed at mount via `pet://external-files-request`). Picking a row reuses
// the typed-path open funnel: `pet://bubble-action` with an external-path
// target → main-window openExternalPaths (registers MRU + opens the `ext:`
// tab + focuses main).
// The mirror listener is driven by hand-invoking the registered handler
// with a synthetic `{ payload }` event (the event mock's `emitTo` passes the
// payload unwrapped — same discipline as PetBubbleApp.test.tsx).
describe('external files search group', () => {
  const prevTree = useVaultStore.getState().fileTree;
  const prevFolders = useExternalFolderStore.getState().folders;
  const prevFiles = useExternalFileStore.getState().files;

  /** The mock event passed to the mirror listener's handler. */
  type ExternalFilesEvent = { payload: { folders: unknown[]; files: unknown[] } };

  /** Resolve the panel's `pet://external-files-updated` handler (registered
   *  on mount) and feed it a snapshot as the main window would. */
  async function pushExternalSnapshot(folders: unknown[], files: unknown[]) {
    await waitFor(() =>
      expect(eventInternals.getListeners('pet://external-files-updated')).toBeDefined(),
    );
    const call = listenMock.mock.calls.find(
      (c: unknown[]) => c[0] === 'pet://external-files-updated',
    );
    const handler = call![1] as (e: ExternalFilesEvent) => void;
    await act(async () => {
      handler({ payload: { folders, files } });
    });
  }

  const folder = (path: string, children: unknown[]) => ({
    path,
    name: path.split('/').pop()!,
    tree: children,
  });
  const file = (path: string) => ({
    path,
    name: path.split('/').pop()!,
    type: 'file' as const,
  });
  const mru = (path: string) => ({ path, name: path.split('/').pop()! });

  afterEach(() => {
    useVaultStore.setState({ fileTree: prevTree });
    useExternalFolderStore.setState({ folders: prevFolders });
    useExternalFileStore.setState({ files: prevFiles });
  });

  it('requests the snapshot after registering its mirror listener (mount-after-initial-emit)', async () => {
    render(<PetPanelApp />);
    await waitFor(() =>
      expect(eventInternals.getListeners('pet://external-files-updated')).toBeDefined(),
    );
    // The main window's initial emit fires before the panel mounts, so the
    // panel re-requests the current snapshot on mount.
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith('pet://external-files-request', {}),
    );
  });

  it('mirrors the snapshot into the panel realm stores and searches it', async () => {
    const { container } = render(<PetPanelApp />);
    await pushExternalSnapshot(
      [folder('/mock/ext/notes', [file('/mock/ext/notes/report.txt')])],
      [mru('/mock/ext/standalone.txt')],
    );
    // The mirror setState'd into this realm's store instances.
    expect(useExternalFolderStore.getState().folders).toHaveLength(1);
    expect(useExternalFileStore.getState().files).toHaveLength(1);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'report' } });
    // Group label + row (FileIcon + name + absolute-path sub).
    expect(container.textContent).toContain('外部文件');
    const items = container.querySelectorAll('.pet-panel-search-item');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('report.txt');
    expect(items[0].textContent).toContain('/mock/ext/notes/report.txt');
    expect(items[0].querySelector('img')).toBeTruthy();
    // Only the external group renders (empty vault tree → no vault Files
    // group, no matching commands/extensions).
    const groups = Array.from(container.querySelectorAll('.pet-panel-search-group'));
    expect(groups).toHaveLength(1);
    expect(groups[0].textContent).toContain('外部文件');
  });

  it('searches MRU external files not covered by a folder', async () => {
    const { container } = render(<PetPanelApp />);
    await pushExternalSnapshot([], [mru('/mock/ext/standalone.txt')]);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'standalone' } });
    const items = container.querySelectorAll('.pet-panel-search-item');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('/mock/ext/standalone.txt');
  });

  it('MRU rows under a pinned folder do not duplicate (folder tree hit wins)', async () => {
    const { container } = render(<PetPanelApp />);
    // MRU contains report.txt (also inside the folder tree) + standalone.txt.
    await pushExternalSnapshot(
      [folder('/mock/ext/notes', [file('/mock/ext/notes/report.txt')])],
      [mru('/mock/ext/notes/report.txt'), mru('/mock/ext/standalone.txt')],
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'report' } });
    // Exactly ONE report.txt row — the folder-tree hit; the covered MRU
    // entry is filtered out (same rule as the Files panel's External block).
    const items = Array.from(container.querySelectorAll('.pet-panel-search-item'));
    expect(items.filter((el) => el.textContent!.includes('report.txt'))).toHaveLength(1);
  });

  it('picking a hit emits the same external-path bubble-action as the typed-path mode', async () => {
    const { container } = render(<PetPanelApp />);
    await pushExternalSnapshot(
      [folder('/mock/ext/notes', [file('/mock/ext/notes/report.txt')])],
      [],
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'report' } });
    await fireEvent.click(container.querySelectorAll('.pet-panel-search-item')[0]);
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith('pet://bubble-action', {
        type: 'navigate',
        target: { kind: 'external-path', id: '/mock/ext/notes/report.txt' },
        source: 'pet-panel-search',
      }),
    );
    // onDone hides the panel after the pick.
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pet_panel_hide'));
  });

  it('no external state → no external group (graceful empty)', async () => {
    const { container } = render(<PetPanelApp />);
    await pushExternalSnapshot([], []);
    useVaultStore.setState({
      fileTree: [{ path: 'readme.md', name: 'readme.md', type: 'file' }],
    });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'readme' } });
    // Vault Files group renders; the「外部文件」 group does not.
    expect(container.textContent).toContain('readme.md');
    const groups = Array.from(container.querySelectorAll('.pet-panel-search-group'));
    expect(groups.some((g) => g.textContent!.includes('外部文件'))).toBe(false);
  });

  it('keyboard nav walks the external group with 1:1 data-search-index', async () => {
    // One vault hit + one external hit → the external row is LAST in the
    // flattened order (extensions → commands → files → external files) and
    // its index equals the number of preceding rows.
    useVaultStore.setState({
      fileTree: [{ path: 'notes/data.csv', name: 'data.csv', type: 'file' }],
    });
    const { container } = render(<PetPanelApp />);
    await pushExternalSnapshot(
      [folder('/mock/ext', [file('/mock/ext/data.txt')])],
      [],
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'data' } });
    const items = Array.from(container.querySelectorAll('.pet-panel-search-item'));
    expect(items.length).toBeGreaterThanOrEqual(2);
    // Indices are unique and sequential 0..n-1 across ALL rows.
    const indices = items.map((el) => el.getAttribute('data-search-index'));
    expect(indices).toEqual(items.map((_, i) => String(i)));
    // The external row (absolute path sub) is the last one.
    const externalRow = items[items.length - 1];
    expect(externalRow.textContent).toContain('/mock/ext/data.txt');
    // Vault rows first, external row after.
    expect(items.findIndex((el) => el.textContent!.includes('/mock/ext/'))).toBe(items.length - 1);

    // Walk the highlight down to the external row, then Enter opens it.
    const input = screen.getByRole('textbox');
    for (let i = 0; i < items.length - 1; i++) {
      fireEvent.keyDown(input, { key: 'ArrowDown' });
    }
    expect(externalRow.classList.contains('is-active')).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith('pet://bubble-action', {
        type: 'navigate',
        target: { kind: 'external-path', id: '/mock/ext/data.txt' },
        source: 'pet-panel-search',
      }),
    );
  });
});

// ── External files broadcast (main-window side, PRD 12-09) ──
// startExternalFilesBroadcast pushes the external state to secondary
// windows: initial snapshot on start, debounced pushes on store changes,
// re-emit on `pet://external-files-request`, and a stop fn that tears
// everything down.
describe('external files broadcast', () => {
  const prevFolders = useExternalFolderStore.getState().folders;
  const prevFiles = useExternalFileStore.getState().files;

  afterEach(() => {
    useExternalFolderStore.setState({ folders: prevFolders });
    useExternalFileStore.setState({ files: prevFiles });
  });

  it('pushes the initial snapshot and answers re-emit requests', async () => {
    useExternalFolderStore.setState({ folders: [] });
    useExternalFileStore.setState({ files: [] });
    const stop = startExternalFilesBroadcast();
    try {
      await waitFor(() =>
        expect(emitMock).toHaveBeenCalledWith('pet://external-files-updated', {
          folders: [],
          files: [],
        }),
      );
      // The request listener registers asynchronously (dynamic import) —
      // wait for it before grabbing the handler.
      await waitFor(() =>
        expect(
          listenMock.mock.calls.some((c: unknown[]) => c[0] === 'pet://external-files-request'),
        ).toBe(true),
      );
      // A secondary window's snapshot request re-emits the current state.
      const reqCall = listenMock.mock.calls.find(
        (c: unknown[]) => c[0] === 'pet://external-files-request',
      );
      const reqHandler = reqCall![1] as () => void;
      emitMock.mockClear();
      reqHandler();
      await waitFor(() =>
        expect(emitMock).toHaveBeenCalledWith('pet://external-files-updated', {
          folders: [],
          files: [],
        }),
      );
    } finally {
      stop();
    }
  });

  it('pushes store changes (debounced) and stops cleanly', async () => {
    useExternalFolderStore.setState({ folders: [] });
    useExternalFileStore.setState({ files: [] });
    const stop = startExternalFilesBroadcast();
    try {
      await waitFor(() =>
        expect(emitMock).toHaveBeenCalledWith('pet://external-files-updated', {
          folders: [],
          files: [],
        }),
      );
      // The request listener registers asynchronously — wait for it so the
      // teardown assertion below is meaningful.
      await waitFor(() =>
        expect(eventInternals.getListeners('pet://external-files-request')).toBeDefined(),
      );
      // A store change re-emits after the ~300ms debounce.
      useExternalFileStore.setState({
        files: [{ path: '/mock/debounced.txt', name: 'debounced.txt' }],
      });
      await waitFor(
        () =>
          expect(emitMock).toHaveBeenCalledWith('pet://external-files-updated', {
            folders: [],
            files: [{ path: '/mock/debounced.txt', name: 'debounced.txt' }],
          }),
        { timeout: 1500 },
      );
    } finally {
      stop();
    }
    // Teardown: the request listener is unlistened (the mock leaves an
    // empty set, not an undefined map entry).
    const reqListeners = eventInternals.getListeners('pet://external-files-request') as
      | ReadonlySet<unknown>
      | undefined;
    expect(reqListeners === undefined || reqListeners.size === 0).toBe(true);
    // A store change after stop does NOT emit (the 300ms debounce window
    // passes with the broadcast stopped).
    emitMock.mockClear();
    useExternalFileStore.setState({
      files: [{ path: '/mock/after-stop.txt', name: 'after-stop.txt' }],
    });
    await new Promise((r) => setTimeout(r, 450));
    expect(
      emitMock.mock.calls.some(([channel]) => channel === 'pet://external-files-updated'),
    ).toBe(false);
  });
});

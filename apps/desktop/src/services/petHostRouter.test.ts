import { describe, it, expect, beforeEach, vi } from 'vitest';

// Tauri APIs are aliased to vi.fn mocks via vitest.workspace.ts.
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { useNavStore } from '@/store/navStore';
import { usePetStore } from '@/store/petStore';
import { useSearchStore } from '@/store/searchStore';
import { useCommandPaletteStore } from '@/store/commandPaletteStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useExtensionPageStore } from '@/store/extensionPageStore';
import { useExtensionStore } from '@/store/extensionStore';
import * as editorIoService from '@/services/editorIoService';
import { clearCommands } from '@/services/commandRegistry';
import { routePetMenuAction, routePetBubbleAction } from './petHostRouter';
import type { PetBubbleActionEvent } from '@/components/pet/PetBubbleApp';

// `@tauri-apps/api/window` is the real installed package (not aliased); in
// jsdom `getCurrentWindow()` would throw, which focusMain swallows. To assert
// the focus path is reached, mock the module so show/setFocus become spies.
const showMock = vi.fn(async () => undefined);
const setFocusMock = vi.fn(async () => undefined);
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ show: showMock, setFocus: setFocusMock }),
}));

const invokeMock = invoke as unknown as import('vitest').Mock;
const emitMock = emit as unknown as import('vitest').Mock;

beforeEach(() => {
  invokeMock.mockClear();
  emitMock.mockClear();
  showMock.mockClear();
  setFocusMock.mockClear();
  invokeMock.mockResolvedValue(undefined);
  useExtensionPageStore.setState({ pages: [] });
  // The MRU list is a persisted slice — left over from a previous case it
  // would make the "records a recent" assertions pass for the wrong reason
  // (and the negative ones fail).
  usePetStore.setState({ recentExtensionIds: [], pinnedExtensionIds: [] });
  // Drop any command a previous case registered so a stale `panel.*` /
  // `extension.openTool.*` id cannot leak into the next lookup.
  clearCommands();
});

describe('routePetMenuAction', () => {
  it('show-main focuses the main window', async () => {
    await routePetMenuAction('show-main');
    expect(showMock).toHaveBeenCalledTimes(1);
    expect(setFocusMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('hide-pet clears pet mode and invokes toggle_pet_mode', async () => {
    usePetStore.setState({ petModeEnabled: true });
    await routePetMenuAction('hide-pet');
    expect(usePetStore.getState().petModeEnabled).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith('toggle_pet_mode');
  });

  it('set-pet-size persists size, invokes set_pet_size, and emits pet://size-changed', async () => {
    await routePetMenuAction('set-pet-size', '150');
    expect(usePetStore.getState().petSize).toBe('150');
    expect(invokeMock).toHaveBeenCalledWith('set_pet_size', { level: '150' });
    expect(emitMock).toHaveBeenCalledWith('pet://size-changed', { size: '150' });
  });

  it('set-pet-size defaults to 100 when size omitted', async () => {
    await routePetMenuAction('set-pet-size');
    expect(usePetStore.getState().petSize).toBe('100');
    expect(invokeMock).toHaveBeenCalledWith('set_pet_size', { level: '100' });
  });

  it('set-pet-opacity persists opacity and invokes set_pet_opacity', async () => {
    await routePetMenuAction('set-pet-opacity', undefined, '50');
    expect(usePetStore.getState().petOpacity).toBe('50');
    expect(invokeMock).toHaveBeenCalledWith('set_pet_opacity', { level: '50' });
  });

  it('set-pet-opacity defaults to 100 when opacity omitted', async () => {
    await routePetMenuAction('set-pet-opacity');
    expect(usePetStore.getState().petOpacity).toBe('100');
    expect(invokeMock).toHaveBeenCalledWith('set_pet_opacity', { level: '100' });
  });

  it('toggle-pet-click-through flips the flag and invokes set_pet_click_through', async () => {
    usePetStore.setState({ petClickThrough: false });
    await routePetMenuAction('toggle-pet-click-through');
    expect(usePetStore.getState().petClickThrough).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('set_pet_click_through', { enabled: true });
  });

  it('toggle-pet-click-through applies an explicit clickThrough payload', async () => {
    usePetStore.setState({ petClickThrough: true });
    await routePetMenuAction('toggle-pet-click-through', undefined, undefined, false);
    expect(usePetStore.getState().petClickThrough).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith('set_pet_click_through', { enabled: false });
  });

  it('exit-app invokes exit_app', async () => {
    await routePetMenuAction('exit-app');
    expect(invokeMock).toHaveBeenCalledWith('exit_app');
  });

  it('global-search opens the search panel and focuses main', async () => {
    useSearchStore.setState({ isOpen: false });
    await routePetMenuAction('global-search');
    expect(useSearchStore.getState().isOpen).toBe(true);
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('command-palette toggles the palette and focuses main', async () => {
    useCommandPaletteStore.setState({ isOpen: false });
    await routePetMenuAction('command-palette');
    expect(useCommandPaletteStore.getState().isOpen).toBe(true);
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('toggle-theme flips the theme and focuses main', async () => {
    useAppearanceStore.setState({ theme: 'light' });
    await routePetMenuAction('toggle-theme');
    expect(useAppearanceStore.getState().theme).toBe('dark');
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('open-ai-settings sets navStore to settings/models and focuses main', async () => {
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction('open-ai-settings');
    expect(useNavStore.getState().currentPage).toBe('settings');
    expect(useNavStore.getState().settingsTab).toBe('models');
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('open-extension-tool runs the extension openTool command without focusing main', async () => {
    const { registerCommand } = await import('@/services/commandRegistry');
    const run = vi.fn(async () => undefined);
    const dispose = registerCommand({
      id: 'extension.openTool.string-unescaper.unescaper',
      title: 'Open: String Unescaper',
      category: 'action',
      run,
    });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'string-unescaper',
    );
    expect(run).toHaveBeenCalledTimes(1);
    // The tool window comes to front on its own — no focusMain.
    expect(showMock).not.toHaveBeenCalled();
    dispose.dispose();
  });

  it('open-extension-tool without a registered tool falls back to Extensions settings + focusMain', async () => {
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'no-tool-extension',
    );
    expect(useNavStore.getState().currentPage).toBe('settings');
    expect(useNavStore.getState().settingsTab).toBe('extensions');
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('open-extension-tool navigates a non-popup contributed page in the main window', async () => {
    // A page that does NOT opt into the popup may depend on the main window's
    // vault/workspace/editor realm (工作日程, 订阅, …), so it keeps the original
    // main-window navigation + focusMain.
    useExtensionPageStore.setState({
      pages: [
        { id: 'ext:demo-ext.report', title: 'Demo report', icon: null, component: () => null, order: 70 },
      ],
    });
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'demo-ext',
    );
    expect(useNavStore.getState().currentPage).toBe('ext:demo-ext.report');
    expect(useNavStore.getState().settingsTab).toBe('appearance');
    expect(showMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalledWith(
      'open_extension_page_window',
      expect.anything(),
    );
  });

  it('open-extension-tool opens a popup-enabled contributed page in the pet popup without focusing main', async () => {
    // `popup: true` pages are self-contained in the popup realm (数据库). Pet
    // search pops the WHOLE feature out in the pet-style popup
    // (`extension-tool-panel`) instead of switching the user into the host app
    // — no nav change, no focusMain, no Extensions settings fallback.
    useExtensionPageStore.setState({
      pages: [
        {
          id: 'ext:demo-ext.report',
          title: 'Demo report',
          icon: null,
          component: () => null,
          order: 70,
          popup: true,
        },
      ],
    });
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'demo-ext',
    );
    expect(invokeMock).toHaveBeenCalledWith('open_extension_page_window', {
      extensionId: 'demo-ext',
      pageId: 'ext:demo-ext.report',
      title: 'Demo report',
      extensionName: 'Demo report',
    });
    expect(useNavStore.getState().currentPage).toBe('editor');
    expect(useNavStore.getState().settingsTab).toBe('appearance');
    expect(showMock).not.toHaveBeenCalled();
    expect(usePetStore.getState().recentExtensionIds).toEqual(['demo-ext']);
  });

  it('names the popup window with the extension display name rather than the page title', async () => {
    const previousRows = useExtensionStore.getState().rows;
    useExtensionStore.setState({
      rows: [{
        entry: {
          id: 'demo-ext',
          name: 'Demo Extension',
          version: '1.0.0',
          tier: 'sandbox',
          trusted: true,
          integrity: {},
          enabled: true,
        },
        state: 'active',
      }],
    });
    useExtensionPageStore.setState({
      pages: [{
        id: 'ext:demo-ext.report',
        title: 'Demo report',
        icon: null,
        component: () => null,
        order: 70,
        popup: true,
      }],
    });
    try {
      await routePetMenuAction(
        'open-extension-tool',
        undefined,
        undefined,
        undefined,
        undefined,
        'demo-ext',
      );
      expect(invokeMock).toHaveBeenCalledWith('open_extension_page_window', {
        extensionId: 'demo-ext',
        pageId: 'ext:demo-ext.report',
        title: 'Demo report',
        extensionName: 'Demo Extension',
      });
    } finally {
      useExtensionStore.setState({ rows: previousRows });
    }
  });

  it('open-extension-tool falls back to the main page + focusMain when the popup open fails', async () => {
    useExtensionPageStore.setState({
      pages: [
        {
          id: 'ext:demo-ext.report',
          title: 'Demo report',
          icon: null,
          component: () => null,
          order: 70,
          popup: true,
        },
      ],
    });
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'open_extension_page_window') throw new Error('popup unavailable');
      return undefined;
    });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'demo-ext',
    );
    expect(useNavStore.getState().currentPage).toBe('ext:demo-ext.report');
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('open-extension-tool prefers a window-tool command over a contributed page', async () => {
    useExtensionPageStore.setState({
      pages: [
        { id: 'ext:both-ext.page', title: 'Page', icon: null, component: () => null, order: 1 },
      ],
    });
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    const { registerCommand } = await import('@/services/commandRegistry');
    const run = vi.fn(async () => undefined);
    const disposable = registerCommand({
      id: 'extension.openTool.both-ext.tool',
      title: 'Open: Both',
      category: 'action',
      run,
    });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'both-ext',
    );
    expect(run).toHaveBeenCalledTimes(1);
    // No page navigation and no settings fallback.
    expect(useNavStore.getState().currentPage).toBe('editor');
    expect(showMock).not.toHaveBeenCalled();
    disposable.dispose();
  });

  it('open-extension-tool records a recent extension when it lands on a non-popup contributed page', async () => {
    // R13: non-popup page-contributed extensions open in the MAIN window (no
    // popup), so nothing else in the chain records them. The router must record
    // the EXTENSION id here — that is what the 最近使用 tile resolves and opens.
    useExtensionPageStore.setState({
      pages: [
        { id: 'ext:demo-ext.report', title: 'Demo report', icon: null, component: () => null, order: 70 },
      ],
    });
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'demo-ext',
    );
    expect(useNavStore.getState().currentPage).toBe('ext:demo-ext.report');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['demo-ext']);
    expect(useNavStore.getState().settingsTab).toBe('appearance');
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('open-extension-tool opens a builtin panel through its panel.<name> command and records it', async () => {
    // R13: builtin panels (activity / sessions / knowledge) are opened by a
    // `panel.<name>` command in the main window. Before this channel existed a
    // recorded builtin panel fell through to the Extensions settings tab.
    const { registerCommand } = await import('@/services/commandRegistry');
    const run = vi.fn(async () => {
      const { useNavStore } = await import('@/store/navStore');
      useNavStore.getState().setCurrentPage('activity');
    });
    const disposable = registerCommand({
      id: 'panel.activity',
      title: 'Activity',
      category: 'panel-mode',
      run,
    });
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'builtin:activity',
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(useNavStore.getState().currentPage).toBe('activity');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['builtin:activity']);
    // A panel lives in the main window, so it must surface it.
    expect(showMock).toHaveBeenCalledTimes(1);
    disposable.dispose();
  });

  it('open-extension-tool with no command and no page does not record a recent', async () => {
    // The Extensions settings fallback is "nothing openable here" — it must
    // never pollute the MRU, or the tile would just bounce back to settings.
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'demo-bare',
    );
    expect(useNavStore.getState().currentPage).toBe('settings');
    expect(useNavStore.getState().settingsTab).toBe('extensions');
    expect(usePetStore.getState().recentExtensionIds).toEqual([]);
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('open-extension-tool falls back to Extensions settings when the extension has neither tool nor page', async () => {
    useExtensionPageStore.setState({
      pages: [
        { id: 'ext:other-ext.page', title: 'Other', icon: null, component: () => null, order: 1 },
      ],
    });
    useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'bare-ext',
    );
    expect(useNavStore.getState().currentPage).toBe('settings');
    expect(useNavStore.getState().settingsTab).toBe('extensions');
    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it('open-extension-tool for builtin:translation invokes open_extension_tool_window directly (no command lookup, no focusMain)', async () => {
    // The built-in translation popup is not an on-disk extension — there is
    // no extension.openTool.* command. The router invokes the Rust window
    // open with the builtin payload (the extension-tool host renders the
    // embedded TranslationPanel for it instead of an iframe) and must NOT
    // focus the main window (the popup floats over the user's app).
    const { registerCommand } = await import('@/services/commandRegistry');
    const run = vi.fn(async () => undefined);
    // A decoy panel.translation command proves the builtin path is taken
    // BEFORE any command lookup — it must never run.
    const disposables = [
      registerCommand({
        id: 'extension.openTool.builtin:translation.translation',
        title: 'Open: Decoy',
        category: 'action',
        run,
      }),
    ];
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'builtin:translation',
    );
    expect(invokeMock).toHaveBeenCalledWith('open_extension_tool_window', {
      extensionId: 'builtin:translation',
      toolId: 'translation',
      entry: 'builtin',
      title: 'Translation',
      extensionName: 'Translation',
    });
    expect(run).not.toHaveBeenCalled();
    expect(showMock).not.toHaveBeenCalled();
    // The open is tracked as a recently used extension (pet-panel search's
    // 最近使用 chip row).
    expect(usePetStore.getState().recentExtensionIds).toContain('builtin:translation');
    for (const d of disposables) d.dispose();
  });

  it('open-extension-tool for builtin:inbox runs the action.open-inbox command (no command lookup fallback)', async () => {
    // The inbox popup is a builtin tool with no on-disk extension and no
    // extension.openTool.* command — the router routes to the registered
    // `action.open-inbox` command, whose run() owns the window open AND the
    // recent-extensions recording. A decoy tool command proves the builtin
    // branch is taken before any lookup.
    const { registerCommand } = await import('@/services/commandRegistry');
    const decoy = vi.fn(async () => undefined);
    const inboxRun = vi.fn(async () => {
      const { usePetStore } = await import('@/store/petStore');
      usePetStore.getState().recordRecentTool('builtin:inbox');
    });
    const disposables = [
      registerCommand({
        id: 'extension.openTool.builtin:inbox.inbox',
        title: 'Open: Decoy',
        category: 'action',
        run: decoy,
      }),
      registerCommand({
        id: 'action.open-inbox',
        title: 'Open Inbox',
        category: 'action',
        run: inboxRun,
      }),
    ];
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'builtin:inbox',
    );
    expect(inboxRun).toHaveBeenCalledTimes(1);
    expect(decoy).not.toHaveBeenCalled();
    // The command (stubbed here) is the sole owner of the open — no direct
    // invoke from the router on this path.
    expect(invokeMock).not.toHaveBeenCalledWith('open_extension_tool_window', expect.objectContaining({
      extensionId: 'builtin:inbox',
    }));
    for (const d of disposables) d.dispose();
  });
});

describe('routePetBubbleAction', () => {
  const showSpy = showMock; // alias for readability

  it('focuses main when the event has no target', async () => {
    await routePetBubbleAction({ type: 'navigate' });
    expect(showSpy).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('file target opens the file in the editor and focuses main', async () => {
    const spy = vi.spyOn(editorIoService, 'openFile').mockResolvedValue(undefined);
    await routePetBubbleAction({
      type: 'navigate',
      target: { kind: 'file', id: 'path/to/note.md' },
    });
    expect(spy).toHaveBeenCalledWith('path/to/note.md', 'note.md');
    expect(showSpy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('task target opens the file (same branch as file)', async () => {
    const spy = vi.spyOn(editorIoService, 'openFile').mockResolvedValue(undefined);
    await routePetBubbleAction({
      type: 'action',
      actionId: 'view',
      target: { kind: 'task', id: 'a/b/task.md' },
    });
    expect(spy).toHaveBeenCalledWith('a/b/task.md', 'task.md');
    spy.mockRestore();
  });

  it('external-path target routes through openExternalPaths and focuses main (pet-panel search path mode)', async () => {
    const spy = vi.spyOn(editorIoService, 'openExternalPaths').mockResolvedValue(1);
    await routePetBubbleAction({
      type: 'navigate',
      target: { kind: 'external-path', id: '/Users/x/Downloads/report.pdf' },
    });
    expect(spy).toHaveBeenCalledWith(['/Users/x/Downloads/report.pdf']);
    expect(showSpy).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('extension-page target navigates to the registered page and focuses main', async () => {
    useExtensionPageStore.setState({
      pages: [{ id: 'ext:demo-ext.report', title: 'Demo report', icon: null, component: () => null, order: 70 }],
    });
    await routePetBubbleAction({
      type: 'action',
      actionId: 'open-report',
      source: 'demo-ext',
      target: { kind: 'extension-page', id: 'ext:demo-ext.report' },
    });
    expect(useNavStore.getState().currentPage).toBe('ext:demo-ext.report');
    expect(showSpy).toHaveBeenCalledTimes(1);
  });

  it('extension-page target opens a popup-opted page in the extension popup without focusing main', async () => {
    useExtensionPageStore.setState({
      pages: [{
        id: 'ext:demo-console.deploy',
        title: '示例面板',
        icon: null,
        component: () => null,
        order: 70,
        popup: true,
      }],
    });
    useNavStore.setState({ currentPage: 'editor' });
    await routePetBubbleAction({
      type: 'action',
      actionId: 'open-deploy',
      source: 'demo-console',
      target: { kind: 'extension-page', id: 'ext:demo-console.deploy' },
    });
    expect(invokeMock).toHaveBeenCalledWith('open_extension_page_window', {
      extensionId: 'demo-console',
      pageId: 'ext:demo-console.deploy',
      title: '示例面板',
      extensionName: '示例面板',
    });
    expect(useNavStore.getState().currentPage).toBe('editor');
    expect(showSpy).not.toHaveBeenCalled();
    expect(usePetStore.getState().recentExtensionIds).toEqual(['demo-console']);
  });

  it('extension-page target falls back to main-window navigation when the popup open fails', async () => {
    useExtensionPageStore.setState({
      pages: [{
        id: 'ext:demo-ext.report',
        title: 'Demo report',
        icon: null,
        component: () => null,
        order: 70,
        popup: true,
      }],
    });
    useNavStore.setState({ currentPage: 'editor' });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'open_extension_page_window') throw new Error('popup unavailable');
      return undefined;
    });
    await routePetBubbleAction({
      type: 'navigate',
      target: { kind: 'extension-page', id: 'ext:demo-ext.report' },
    });
    expect(useNavStore.getState().currentPage).toBe('ext:demo-ext.report');
    expect(showSpy).toHaveBeenCalledTimes(1);
  });

  it('extension-page target only focuses main when the page id is not registered (dangling id)', async () => {
    useExtensionPageStore.setState({ pages: [] });
    useNavStore.setState({ currentPage: 'editor' });
    await routePetBubbleAction({
      type: 'action',
      actionId: 'open-report',
      target: { kind: 'extension-page', id: 'ext:gone.page' },
    });
    expect(useNavStore.getState().currentPage).toBe('editor');
    expect(showSpy).toHaveBeenCalledTimes(1);
  });
});

describe('explicit pet extension destination', () => {
  const first = { id: 'ext:demo.first', title: 'First', icon: null, component: () => null, order: 1 };
  const second = { ...first, id: 'ext:demo.second', popup: true };
  beforeEach(() => {
    useExtensionPageStore.setState({ pages: [first, second] });
    useNavStore.setState({ currentPage: 'editor' });
  });

  it('opens translation in main through its built-in panel command', async () => {
    const { registerCommand } = await import('@/services/commandRegistry');
    registerCommand({
      id: 'panel.translation', title: 'Go to Translation', category: 'panel-mode',
      run: () => useNavStore.getState().setCurrentPage('translation'),
    });
    await routePetMenuAction('open-extension-tool', undefined, undefined, undefined, undefined,
      'builtin:translation', { target: 'main' });
    expect(useNavStore.getState().currentPage).toBe('translation');
    expect(setFocusMock).toHaveBeenCalledOnce();
    expect(invokeMock).not.toHaveBeenCalledWith('open_extension_tool_window', expect.anything());
  });

  it('opens the first popup-capable page even when a regular page is registered first', async () => {
    await routePetMenuAction('open-extension-tool', undefined, undefined, undefined, undefined,
      'demo', { target: 'popup' });
    expect(invokeMock).toHaveBeenCalledWith('open_extension_page_window',
      expect.objectContaining({ pageId: second.id }));
    expect(showMock).not.toHaveBeenCalled();
  });

  it('bypasses the tool and popup for the exact main page and confirms after focus', async () => {
    const { registerCommand } = await import('@/services/commandRegistry');
    const run = vi.fn();
    registerCommand({ id: 'extension.openTool.demo.quick', title: 'Quick', category: 'action', run });
    await routePetMenuAction('open-extension-tool', undefined, undefined, undefined, undefined,
      'demo', { target: 'main', pageId: second.id, requestId: 'switch' });
    expect(run).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith('open_extension_page_window', expect.anything());
    expect(useNavStore.getState().currentPage).toBe(second.id);
    expect(setFocusMock).toHaveBeenCalledTimes(1);
    expect(usePetStore.getState().recentExtensionIds).toEqual(['demo']);
    expect(emitMock).toHaveBeenCalledWith('pet://extension-main-result', { requestId: 'switch', opened: true });
  });

  it('does not replace a missing or unrelated page with another page', async () => {
    await routePetMenuAction('open-extension-tool', undefined, undefined, undefined, undefined,
      'demo', { target: 'main', pageId: 'ext:other.first', requestId: 'missing' });
    expect(useNavStore.getState().currentPage).toBe('editor');
    expect(showMock).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledWith('pet://extension-main-result', { requestId: 'missing', opened: false });
  });

  it('rejects a handoff if main window focus failed', async () => {
    setFocusMock.mockRejectedValueOnce(new Error('no focus'));
    await routePetMenuAction('open-extension-tool', undefined, undefined, undefined, undefined,
      'demo', { target: 'main', requestId: 'failed' });
    expect(emitMock).toHaveBeenCalledWith('pet://extension-main-result', { requestId: 'failed', opened: false });
    expect(usePetStore.getState().recentExtensionIds).toEqual([]);
  });
});

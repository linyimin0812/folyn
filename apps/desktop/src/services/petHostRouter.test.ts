import { describe, it, expect, beforeEach, vi } from 'vitest';

// Tauri APIs are aliased to vi.fn mocks via vitest.workspace.ts.
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { useNavStore } from '@/store/navStore';
import { usePetStore } from '@/store/petStore';
import { useSearchStore } from '@/store/searchStore';
import { useCommandPaletteStore } from '@/store/commandPaletteStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useAiStore } from '@/store/aiStore';
import { useExtensionPageStore } from '@/store/extensionPageStore';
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

  it('open-extension-tool navigates to a contributed page when the extension has no window tool', async () => {
    // A third-party extension may contribute a PAGE (extensionPageStore, nav
    // id `ext:<extensionId>.<pageId>`) instead of a window tool. It is
    // searchable but has no `extension.openTool.*` command, so the page is its
    // only openable surface — not the Extensions settings tab.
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
    // The settings fallback must NOT have run.
    expect(useNavStore.getState().settingsTab).toBe('appearance');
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

  it('open-extension-tool records a recent extension when it lands on a contributed page', async () => {
    // R13: page-contributed extensions open in the MAIN window (no popup), so
    // nothing else in the chain records them. The router must record the
    // EXTENSION id here — that is what the 最近使用 tile resolves and re-opens.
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
    });
    expect(run).not.toHaveBeenCalled();
    expect(showMock).not.toHaveBeenCalled();
    // The open is tracked as a recently used extension (pet-panel search's
    // 最近使用 chip row).
    expect(usePetStore.getState().recentExtensionIds).toContain('builtin:translation');
    for (const d of disposables) d.dispose();
  });

  it('open-extension-tool for builtin:ai-chat invokes open_extension_tool_window without recording a recent', async () => {
    // AI chat is a builtin TOOL with no on-disk extension (PRD
    // 12-11-pet-chat-tool-popup). It is a DEFAULT-PINNED tile, so the open must
    // NOT touch the MRU list — otherwise the same tool would appear twice in
    // the launcher (已固定 + 最近使用).
    const { registerCommand } = await import('@/services/commandRegistry');
    const decoy = vi.fn(async () => undefined);
    const disposable = registerCommand({
      id: 'extension.openTool.builtin:ai-chat.chat',
      title: 'Open: Decoy',
      category: 'action',
      run: decoy,
    });
    usePetStore.setState({ recentExtensionIds: [], pinnedExtensionIds: ['builtin:ai-chat'] });
    await routePetMenuAction(
      'open-extension-tool',
      undefined,
      undefined,
      undefined,
      undefined,
      'builtin:ai-chat',
    );
    expect(invokeMock).toHaveBeenCalledWith('open_extension_tool_window', {
      extensionId: 'builtin:ai-chat',
      toolId: 'chat',
      entry: 'builtin',
      title: 'AI Chat',
    });
    expect(decoy).not.toHaveBeenCalled();
    expect(showMock).not.toHaveBeenCalled();
    expect(usePetStore.getState().recentExtensionIds).toEqual([]);
    disposable.dispose();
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
      usePetStore.getState().recordRecentExtension('builtin:inbox');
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

  it('chat target switches the session and opens the AI chat TOOL popup', async () => {
    useAiStore.setState({
      sessions: [
        { id: 's0', messages: [] },
        { id: 's1', messages: [] },
      ] as never,
      activeSessionId: 's0',
    });
    await routePetBubbleAction({ type: 'navigate', target: { kind: 'chat', id: 's1' } });
    // Chat is no longer a pet-panel body mode (PRD 12-11-pet-chat-tool-popup):
    // the jump opens the builtin:ai-chat popup — the same path the 已固定 tile
    // takes — and never shows/expands the panel.
    expect(useAiStore.getState().activeSessionId).toBe('s1');
    expect(invokeMock).toHaveBeenCalledWith('open_extension_tool_window', {
      extensionId: 'builtin:ai-chat',
      toolId: 'chat',
      entry: 'builtin',
      title: 'AI Chat',
    });
    expect(invokeMock).not.toHaveBeenCalledWith('pet_panel_show');
    expect(emitMock.mock.calls).toEqual([]);
    // The popup surfaces itself — no app switch.
    expect(showMock).not.toHaveBeenCalled();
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

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { registerFileTypeHandler } from '@/components/file-types/registry';
import {
  registerCommand,
  registerCommands,
  getCommands,
  getCommand,
  clearCommands,
  runCommand,
  registerBuiltinCommands,
  unregisterCommand,
  type Command,
} from './commandRegistry';

// Mock the stores / hooks referenced by registerBuiltinCommands so seeded
// commands don't touch real persistence / Tauri IPC. vi.hoisted ensures the
// spy handles exist before vi.mock factories run (mocks are hoisted above
// imports).
const {
  toggleThemeMock,
  setCurrentPageMock,
  setActivePanelMock,
  setViewModeMock,
  openPanelMock,
  exportMarkdownMock,
  exportHtmlMock,
  requestNewItemMock,
  toggleFocusModeMock,
  modeTab,
  appearanceState,
} = vi.hoisted(() => ({
  toggleThemeMock: vi.fn(),
  setCurrentPageMock: vi.fn(),
  setActivePanelMock: vi.fn(),
  setViewModeMock: vi.fn(),
  openPanelMock: vi.fn(),
  exportMarkdownMock: vi.fn(),
  exportHtmlMock: vi.fn(),
  requestNewItemMock: vi.fn(),
  toggleFocusModeMock: vi.fn(),
  modeTab: { id: 'vault:note.md', fileType: 'markdown' },
  // Mutable appearance flags — a test flips one to prove `enabled()` follows it.
  appearanceState: {
    enableActivityPanel: true,
    enableSessionsPanel: true,
    enableKnowledgePanel: true,
    enableTranslationPanel: true,
  },
}));

vi.mock('@/store/navStore', () => ({
  useNavStore: {
    getState: () => ({
      setCurrentPage: setCurrentPageMock,
    }),
  },
}));

vi.mock('@/store/appearanceStore', () => ({
  useAppearanceStore: {
    getState: () => ({
      toggleTheme: toggleThemeMock,
      enableWikiPanel: true,
      showAiPanel: true,
      ...appearanceState,
    }),
  },
}));

vi.mock('@/store/editorStore', () => ({
  useEditorStore: {
    getState: () => ({
      setActivePanel: setActivePanelMock,
      setViewMode: setViewModeMock,
      activeTabId: modeTab.id,
      tabs: [modeTab],
    }),
  },
}));

vi.mock('@/store/editorViewState', () => ({
  useEditorViewStateStore: {
    getState: () => ({
      toggleFocusMode: toggleFocusModeMock,
    }),
  },
}));

vi.mock('@/store/searchStore', () => ({
  useSearchStore: {
    getState: () => ({ openPanel: openPanelMock }),
  },
}));

vi.mock('@/hooks/useExport', () => ({
  exportActiveMarkdown: exportMarkdownMock,
  exportActiveHtml: exportHtmlMock,
}));

vi.mock('./newItemBridge', () => ({
  requestNewItem: requestNewItemMock,
}));

// The workspace aliases '@tauri-apps/api/core' to a shared vi.fn mock —
// import it to assert the inbox command's invoke payload.
import { invoke } from '@tauri-apps/api/core';
const invokeMock = invoke as unknown as import('vitest').Mock;
registerFileTypeHandler({
  id: 'markdown',
  extensions: ['md'],
  modes: [
    { id: 'preview', kind: 'component', component: () => null },
    { id: 'live', kind: 'shell-editor' },
    { id: 'edit', kind: 'shell-editor' },
  ],
});

function makeCommand(id: string, run: () => void = vi.fn()): Command {
  return { id, title: id, category: 'action', run };
}

beforeEach(() => {
  clearCommands();
  invokeMock.mockClear();
  invokeMock.mockResolvedValue(undefined);
  toggleThemeMock.mockClear();
  setCurrentPageMock.mockClear();
  setActivePanelMock.mockClear();
  setViewModeMock.mockClear();
  openPanelMock.mockClear();
  exportMarkdownMock.mockClear();
  exportHtmlMock.mockClear();
  requestNewItemMock.mockClear();
  toggleFocusModeMock.mockClear();
  Object.assign(appearanceState, {
    enableActivityPanel: true,
    enableSessionsPanel: true,
    enableKnowledgePanel: true,
    enableTranslationPanel: true,
  });
});

describe('commandRegistry — basic registration', () => {
  it('registers and returns a command', () => {
    const cmd = makeCommand('a');
    registerCommand(cmd);
    expect(getCommands()).toHaveLength(1);
    expect(getCommand('a')).toBe(cmd);
  });

  it('registers many commands at once', () => {
    registerCommands([makeCommand('a'), makeCommand('b'), makeCommand('c')]);
    expect(getCommands().map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('replaces a command when re-registered with the same id', () => {
    const first = makeCommand('a');
    const second = makeCommand('a');
    registerCommand(first);
    registerCommand(second);
    expect(getCommands()).toHaveLength(1);
    expect(getCommand('a')).toBe(second);
  });

  it('clears all commands', () => {
    registerCommands([makeCommand('a'), makeCommand('b')]);
    clearCommands();
    expect(getCommands()).toHaveLength(0);
  });
});

describe('commandRegistry — runCommand', () => {
  it('runs a registered command', async () => {
    const run = vi.fn();
    registerCommand({ id: 'a', title: 'A', category: 'action', run });
    await runCommand('a');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the command is unknown', async () => {
    await expect(runCommand('nope')).resolves.toBeUndefined();
  });

  it('catches and logs errors from a failing command', async () => {
    const err = new Error('boom');
    const run = vi.fn(() => {
      throw err;
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    registerCommand({ id: 'bad', title: 'Bad', category: 'action', run });
    await expect(runCommand('bad')).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('commandRegistry — registerBuiltinCommands', () => {
  it('seeds the expected action command ids', () => {
    registerBuiltinCommands();
    const ids = getCommands().filter((c) => c.category === 'action').map((c) => c.id);
    expect(ids).toEqual([
      'action.toggle-theme',
      'action.new-research-window',
      'action.recent-windows',
      'action.new-file',
      'action.new-folder',
      'action.open-external-file',
      'action.import-external',
      'action.export-markdown',
      'action.export-html',
      'action.open-global-search',
      'action.toggle-focus-mode',
      'action.presentation-mode',
      'action.open-inbox',
    ]);
  });

  it('seeds the expected panel/mode command ids', () => {
    registerBuiltinCommands();
    const ids = getCommands()
      .filter((c) => c.category === 'panel-mode')
      .map((c) => c.id);
    expect(ids).toEqual([
      'panel.files',
      'panel.settings',
      'panel.translation',
      'panel.activity',
      'panel.sessions',
      'panel.knowledge',
      'mode.preview',
      'mode.live',
      'mode.edit',
      'mode.split',
    ]);
  });

  it('seeds no file commands (files are sourced dynamically)', () => {
    registerBuiltinCommands();
    expect(getCommands().filter((c) => c.category === 'file')).toHaveLength(0);
  });

  it('is idempotent (re-seed replaces, does not duplicate)', () => {
    registerBuiltinCommands();
    registerBuiltinCommands();
    const ids = getCommands().map((c) => c.id);
    expect(ids.filter((id) => id === 'action.toggle-theme')).toHaveLength(1);
  });

  it('action.new-file switches to files panel and requests a new item', async () => {
    registerBuiltinCommands();
    await runCommand('action.new-file');
    expect(setCurrentPageMock).toHaveBeenCalledWith('editor');
    expect(setActivePanelMock).toHaveBeenCalledWith('files');
    expect(requestNewItemMock).toHaveBeenCalledWith('file');
  });

  it('action.open-global-search opens the search panel', async () => {
    registerBuiltinCommands();
    await runCommand('action.open-global-search');
    expect(openPanelMock).toHaveBeenCalledTimes(1);
  });

  it('sets supported Markdown modes and rejects a split command on Markdown', async () => {
    registerBuiltinCommands();
    expect(getCommand('mode.preview')?.title).toBe('View: Reading');
    expect(getCommand('mode.split')?.enabled?.()).toBe(false);
    await runCommand('mode.split');
    expect(setViewModeMock).not.toHaveBeenCalled();
    await runCommand('mode.preview');
    expect(setViewModeMock).toHaveBeenCalledWith('preview');
    await runCommand('mode.live');
    expect(setViewModeMock).toHaveBeenCalledWith('live');
  });

  it('action.toggle-focus-mode switches to editor page and toggles focus mode', async () => {
    registerBuiltinCommands();
    await runCommand('action.toggle-focus-mode');
    expect(setCurrentPageMock).toHaveBeenCalledWith('editor');
    expect(toggleFocusModeMock).toHaveBeenCalledTimes(1);
  });

  it('panel.settings opens settings page', async () => {
    registerBuiltinCommands();
    await runCommand('panel.settings');
    expect(setCurrentPageMock).toHaveBeenCalledWith('settings');
  });

  it('panel.activity navigates to the activity page', async () => {
    registerBuiltinCommands();
    await runCommand('panel.activity');
    expect(setCurrentPageMock).toHaveBeenCalledWith('activity');
  });

  it('panel.sessions goes to the editor surface with the sessions panel', async () => {
    registerBuiltinCommands();
    await runCommand('panel.sessions');
    expect(setCurrentPageMock).toHaveBeenCalledWith('editor');
    expect(setActivePanelMock).toHaveBeenCalledWith('sessions');
  });

  it('panel.knowledge goes to the editor surface with the knowledge panel', async () => {
    registerBuiltinCommands();
    await runCommand('panel.knowledge');
    expect(setCurrentPageMock).toHaveBeenCalledWith('editor');
    expect(setActivePanelMock).toHaveBeenCalledWith('knowledge');
  });

  it('the new panel commands follow their appearance flags', () => {
    registerBuiltinCommands();
    const flagById: Record<string, keyof typeof appearanceState> = {
      'panel.activity': 'enableActivityPanel',
      'panel.sessions': 'enableSessionsPanel',
      'panel.knowledge': 'enableKnowledgePanel',
    };
    for (const [id, flag] of Object.entries(flagById)) {
      appearanceState[flag] = true;
      expect(getCommand(id)?.enabled?.()).toBe(true);
      appearanceState[flag] = false;
      expect(getCommand(id)?.enabled?.()).toBe(false);
    }
  });

  // Contract: every built-in panel in EXTENSIONS is reachable from the pet
  // panel's search. `PetPanelSearchResults` resolves a built-in to the
  // `panel.<name>` command and only falls back to `emitOpenExtensionTool`
  // (and ultimately the Settings → Extensions page) when that command is
  // missing. A built-in def without a matching command therefore shows up as
  // "clicked the panel, landed on the extensions settings page".
  it('every BUILTIN_PANEL_DEFS entry has a panel.<name> command', async () => {
    const { BUILTIN_PANEL_DEFS } = await import('@/store/extensionStore');
    registerBuiltinCommands();
    const missing = BUILTIN_PANEL_DEFS.filter(
      (def) => getCommand(`panel.${def.id.slice('builtin:'.length)}`) === undefined,
    ).map((def) => def.id);
    expect(missing).toEqual([]);
  });

  // The inbox command (PRD 09-19-inbox-command-popup): the pet panel's
  // Inbox tab was removed — running this command opens the extension-tool
  // popup with the built-in inbox host (the same open_extension_tool_window
  // call petHostRouter makes for builtin:translation).
  it('action.open-inbox opens the extension-tool window with builtin:inbox', async () => {
    registerBuiltinCommands();
    await runCommand('action.open-inbox');
    expect(invokeMock).toHaveBeenCalledWith('open_extension_tool_window', {
      extensionId: 'builtin:inbox',
      toolId: 'inbox',
      entry: 'builtin',
      title: 'Inbox',
      extensionName: '收件箱',
    });
  });

  it('action.open-inbox records builtin:inbox as a recently used extension', async () => {
    registerBuiltinCommands();
    const { usePetStore } = await import('@/store/petStore');
    usePetStore.setState({ recentExtensionIds: [] });
    await runCommand('action.open-inbox');
    expect(usePetStore.getState().recentExtensionIds).toContain('builtin:inbox');
  });
});

describe('commandRegistry / register disposable + unregister', () => {
  beforeEach(() => {
    clearCommands();
  });

  it('registerCommand returns a disposable that removes the command', () => {
    const cmd: Command = { id: 'disposable.test', title: 'T', category: 'action', run: () => {} };
    const handle = registerCommand(cmd);
    expect(getCommand('disposable.test')).toBe(cmd);
    handle.dispose();
    expect(getCommand('disposable.test')).toBeUndefined();
  });

  it('dispose is a no-op if the command was re-registered (late dispose safe)', () => {
    const first: Command = { id: 're.test', title: '1', category: 'action', run: () => {} };
    const second: Command = { id: 're.test', title: '2', category: 'action', run: () => {} };
    const handle = registerCommand(first);
    registerCommand(second);
    handle.dispose();
    expect(getCommand('re.test')).toBe(second);
  });

  it('unregisterCommand removes by id and returns true/false', () => {
    expect(unregisterCommand('absent')).toBe(false);
    registerCommand({ id: 'rm.me', title: 'R', category: 'action', run: () => {} });
    expect(unregisterCommand('rm.me')).toBe(true);
    expect(getCommand('rm.me')).toBeUndefined();
  });
});

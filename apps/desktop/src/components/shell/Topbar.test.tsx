import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Topbar } from './Topbar';
import markdownHandler from '@/components/file-types/markdown';
import { registerFileTypeHandler } from '@/components/file-types/registry';
import { useNavStore } from '@/store/navStore';
import { useTerminalStore } from '@/store/terminalStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { useEditorStore } from '@/store/editorStore';
import type { FileTab } from '@/store/editorStore';

vi.mock('@/components/file-types/markdown/MarkdownPreview', () => ({ MarkdownPreview: () => null }));
vi.mock('@/components/editor/ExportMenu', () => ({
  ExportMenu: () => null,
}));
vi.mock('@/components/shell/LanguageSwitcher', () => ({
  LanguageSwitcher: () => null,
}));
vi.mock('@/components/sidebar/SidebarActions', () => ({
  MoveDialog: () => null,
}));
vi.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark', toggleTheme: vi.fn() }),
}));

beforeEach(() => {
  useNavStore.setState({ currentPage: 'editor' });
  useTerminalStore.setState({ sessions: [], activeId: null });
  useEditorViewStateStore.setState({ terminalPanelVisible: false, terminalInRightDock: false });
  useEditorStore.setState({ tabs: [], activeTabId: null, viewMode: 'split' });
});

afterEach(() => cleanup());

describe('Topbar terminal icon', () => {
  it('shows the terminal icon without the + menu', () => {
    render(<Topbar />);
    expect(screen.getByTitle('打开终端')).toBeTruthy();
    expect(screen.queryByTitle('新建终端或浏览器')).toBeNull();
  });

  it('creates a terminal session and opens the dock when none exists', () => {
    render(<Topbar />);
    fireEvent.click(screen.getByTitle('打开终端'));
    expect(useTerminalStore.getState().sessions).toHaveLength(1);
    expect(useEditorViewStateStore.getState().terminalPanelVisible).toBe(true);
  });

  it('toggles the existing terminal panel without adding a session', () => {
    useTerminalStore.setState({
      sessions: [{ id: 'term-1', title: '终端 1', status: 'running', createdAt: 1 }],
      activeId: 'term-1',
    });
    useEditorViewStateStore.setState({ terminalPanelVisible: true });

    render(<Topbar />);
    fireEvent.click(screen.getByTitle('收起终端'));
    expect(useTerminalStore.getState().sessions).toHaveLength(1);
    expect(useEditorViewStateStore.getState().terminalPanelVisible).toBe(false);

    fireEvent.click(screen.getByTitle('展开终端'));
    expect(useTerminalStore.getState().sessions).toHaveLength(1);
    expect(useEditorViewStateStore.getState().terminalPanelVisible).toBe(true);
  });
});

describe('Topbar Markdown modes', () => {
  beforeEach(() => {
    const registration = registerFileTypeHandler(markdownHandler);
    useEditorStore.setState({
      tabs: [{
        id: 'm1', name: 'doc.md', path: '/vault/doc.md', content: '# Doc', isDirty: false,
        fileType: 'markdown', activity: 'files', viewMode: 'live',
      } as FileTab],
      activeTabId: 'm1',
      viewMode: 'live',
    });
    return () => registration.dispose();
  });

  it('keeps distinct Markdown icons paired with the source, live and reading controls', () => {
    render(<Topbar />);

    expect(screen.queryByRole('button', { name: /后退|前进/ })).toBeNull();
    const icons = new Set<string>();
    for (const [name, mode] of [['源码', 'edit'], ['实时编辑', 'live'], ['阅读', 'preview']]) {
      const button = screen.getByRole('button', { name });
      const icon = button.querySelector('svg[aria-hidden="true"]');
      if (!icon) throw new Error(`Missing icon for ${name}`);
      icons.add(icon.innerHTML);
      fireEvent.click(button);
      expect(useEditorStore.getState().viewMode).toBe(mode);
      expect(button.getAttribute('aria-pressed')).toBe('true');
    }
    expect(icons.size).toBe(3);
  });

  // PRD §12: the live-only Topbar outline button was removed — the outline
  // toggle lives in the per-pane floating tool rail (markdownToolRail) in
  // BOTH the reading and live views. Regression guard: no outline button in
  // the Topbar even with a markdown tab shown in live mode.
  it('renders no outline button in live mode (moved to the pane rail)', () => {
    render(<Topbar />);
    // The button is gone entirely — not even in live mode with a markdown tab
    // active (the exact condition the old Topbar button rendered under).
    expect(screen.queryByTitle('大纲')).toBeNull();
    expect(screen.queryByLabelText('大纲')).toBeNull();
    // Sanity: the Topbar itself rendered (terminal action present).
    expect(screen.getByTitle('打开终端')).toBeTruthy();
  });
});

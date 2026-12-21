import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Topbar } from './Topbar';
import markdownHandler from '@/components/file-types/markdown';
import { registerFileTypeHandler } from '@/components/file-types/registry';
import { useNavStore } from '@/store/navStore';
import { useTerminalStore } from '@/store/terminalStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { useEditorStore } from '@/store/editorStore';
import { useEditorPrefsStore } from '@/store/editorPrefsStore';
import { useExtensionFileViewStore } from '@/store/extensionFileViewStore';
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
  useEditorViewStateStore.setState({
    terminalPanelVisible: false,
    terminalInRightDock: false,
    markmapMode: false,
    outlineVisible: false,
    presentationMode: false,
  });
  useExtensionFileViewStore.setState({ modes: [], mode: 'preview', current: null, presenting: null });
  useEditorStore.setState({ tabs: [], activeTabId: null, viewMode: 'split' });
  useEditorPrefsStore.setState({ enableMarkdownLiveMode: true, enableMarkdownSplitMode: true });
});

afterEach(() => {
  cleanup();
  useEditorPrefsStore.setState({ enableMarkdownLiveMode: true, enableMarkdownSplitMode: true });
});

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

  it('keeps distinct Markdown icons paired with the source, live, split and reading controls', () => {
    render(<Topbar />);

    expect(screen.queryByRole('button', { name: /后退|前进/ })).toBeNull();
    const icons = new Set<string>();
    for (const [name, mode] of [['源码', 'edit'], ['实时编辑', 'live'], ['分屏', 'split'], ['阅读', 'preview']]) {
      const button = screen.getByRole('button', { name });
      const icon = button.querySelector('svg[aria-hidden="true"]');
      if (!icon) throw new Error(`Missing icon for ${name}`);
      icons.add(icon.innerHTML);
      fireEvent.click(button);
      expect(useEditorStore.getState().viewMode).toBe(mode);
      expect(button.getAttribute('aria-pressed')).toBe('true');
    }
    expect(icons.size).toBe(4);
  });

  it('hides the live and split mode buttons when disabled in editor preferences', () => {
    useEditorPrefsStore.setState({ enableMarkdownLiveMode: false, enableMarkdownSplitMode: false });
    render(<Topbar />);
    expect(screen.getByRole('button', { name: '源码' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '阅读' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '实时编辑' })).toBeNull();
    expect(screen.queryByRole('button', { name: '分屏' })).toBeNull();
  });

  it('renders the markdown tool buttons for preview/live/split but not source mode', () => {
    render(<Topbar />);
    expect(screen.getByTitle('思维导图预览')).toBeTruthy();
    expect(screen.getByTitle('大纲')).toBeTruthy();
    expect(screen.getByTitle('演示模式 (Ctrl/Cmd+Shift+F5)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '源码' }));
    expect(screen.queryByTitle('思维导图预览')).toBeNull();
    expect(screen.queryByTitle('大纲')).toBeNull();
    expect(screen.queryByTitle('演示模式 (Ctrl/Cmd+Shift+F5)')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '阅读' }));
    expect(screen.getByTitle('思维导图预览')).toBeTruthy();
  });

  it('toggles outline visibility from the Topbar', () => {
    render(<Topbar />);
    fireEvent.click(screen.getByTitle('大纲'));
    expect(useEditorViewStateStore.getState().outlineVisible).toBe(true);
    expect(screen.getByTitle('大纲').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTitle('大纲'));
    expect(useEditorViewStateStore.getState().outlineVisible).toBe(false);
  });

  it('enters markmap from live mode (flag first, then reading mode) and toggles it in reading', () => {
    render(<Topbar />);
    fireEvent.click(screen.getByTitle('思维导图预览'));
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
    expect(useEditorStore.getState().viewMode).toBe('preview');

    fireEvent.click(screen.getByTitle('正常预览'));
    expect(useEditorViewStateStore.getState().markmapMode).toBe(false);
    expect(useEditorStore.getState().viewMode).toBe('preview');
  });

  it('toggles markmap in place in reading/split and toggles presentation mode', () => {
    useEditorStore.setState({ viewMode: 'split' });
    render(<Topbar />);
    fireEvent.click(screen.getByTitle('思维导图预览'));
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
    expect(useEditorStore.getState().viewMode).toBe('split');

    fireEvent.click(screen.getByTitle('演示模式 (Ctrl/Cmd+Shift+F5)'));
    expect(useEditorViewStateStore.getState().presentationMode).toBe(true);
  });

  it('drives an extension-hosted markdown file view through its own mode store', () => {
    useNavStore.setState({ currentPage: 'ext:demo-ext.preview' });
    useExtensionFileViewStore.setState({
      modes: ['edit', 'live', 'split', 'preview'],
      mode: 'live',
      current: { path: '/vault/doc.md', content: '# Doc' },
      presenting: null,
    });
    render(<Topbar />);
    fireEvent.click(screen.getByTitle('思维导图预览'));
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
    expect(useExtensionFileViewStore.getState().mode).toBe('preview');

    fireEvent.click(screen.getByTitle('演示模式 (Ctrl/Cmd+Shift+F5)'));
    expect(useExtensionFileViewStore.getState().presenting?.path).toBe('/vault/doc.md');
  });
});

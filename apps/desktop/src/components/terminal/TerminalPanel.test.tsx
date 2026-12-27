import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { TerminalPanel } from './TerminalPanel';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { useTerminalStore } from '@/store/terminalStore';

// Avoid mounting xterm (needs canvas) — the panel layout is what we test.
vi.mock('@/components/terminal/TerminalView', () => ({
  TerminalView: () => <div data-testid="term-view" />,
}));

afterEach(cleanup);

beforeEach(() => {
  useEditorViewStateStore.setState({ terminalPanelVisible: true, terminalInRightDock: false });
  useTerminalStore.setState({ sessions: [], activeId: null });
});

describe('TerminalPanel (bottom)', () => {
  it('renders the session tab row with an add button', () => {
    useTerminalStore.getState().addSession();
    const { container } = render(<TerminalPanel />);
    expect(container.querySelector('div.font-mono')).toBeTruthy();
    expect(container.querySelector('button[title="新建终端"]')).toBeTruthy();
  });

  it('moves the terminal to the right dock via the columns toggle', () => {
    useTerminalStore.getState().addSession();
    render(<TerminalPanel />);
    const toggle = document.querySelector('button[title="在右侧栏显示终端"]') as HTMLButtonElement;
    fireEvent.click(toggle);
    expect(useEditorViewStateStore.getState().terminalPanelVisible).toBe(false);
    expect(useEditorViewStateStore.getState().terminalInRightDock).toBe(true);
  });
});

it('restarts an agent with the same arguments and vault in a fresh PTY', () => {
  const launch = { title: 'Custom', executable: '/my agent', args: ['--name', 'one two'], cwd: '/notes' };
  const id = useTerminalStore.getState().addSession(launch);
  useTerminalStore.getState().setStatus(id, 'exited');
  const { getByTitle } = render(<TerminalPanel />);
  fireEvent.click(getByTitle('重新启动'));
  const sessions = useTerminalStore.getState().sessions;
  expect(sessions).toHaveLength(1);
  expect(sessions[0].id).not.toBe(id);
  expect(sessions[0].launch).toEqual(launch);
});

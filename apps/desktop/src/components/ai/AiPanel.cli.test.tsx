import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useAiStore } from '@/store/aiStore';
import { AiPanel } from './AiPanel';

const { start, send, acquire, flush } = vi.hoisted(() => ({
  start: vi.fn(), send: vi.fn(), acquire: vi.fn(), flush: vi.fn(),
}));
vi.mock('@/services/cliSessions', () => ({
  getAdapterForParticipant: acquire,
  ensureCollabBridge: vi.fn().mockResolvedValue(undefined),
  cancelParticipants: vi.fn().mockResolvedValue(undefined),
  releaseParticipants: vi.fn().mockResolvedValue(undefined),
  releaseParticipant: vi.fn().mockResolvedValue(undefined),
  cancelAdapterTurn: vi.fn().mockResolvedValue(undefined),
  supportsAgentCollab: () => false,
}));
vi.mock('@/services/editorIoService', () => ({
  flushAutoSaves: flush, checkDiskChanges: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./VoiceInputButton', () => ({ VoiceInputButton: () => null }));

function setup() {
  Element.prototype.scrollIntoView ??= () => {};
  useAiConfigStore.setState({ cliAdapter: 'claude', cliPaths: { claude: '/test/claude', codex: '/test/codex' } });
  const store = useAiStore.getState();
  const sid = store.createSession();
  store.setSessionMode(sid, 'agent');
  acquire.mockImplementation((_participantId, id) => ({ id, start, send, onEvent: vi.fn(), offEvent: vi.fn() }));
  render(<AiPanel embedded />);
  return sid;
}

function submit(text: string) {
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

afterEach(() => {
  cleanup();
  useAiStore.setState({ sessions: [], activeSessionId: null });
  vi.clearAllMocks();
});

it('binds the agent to the conversation and keeps the default, path, history and resume independent', async () => {
  const sid = setup();
  fireEvent.click(screen.getByTitle('Claude Code'));
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  expect(useAiConfigStore.getState().cliAdapter).toBe('claude');
  submit('one');
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  const store = useAiStore.getState();
  expect(store.getSession(sid)?.messages.at(-1)?.cliAdapter).toBe('codex');
  act(() => {
    const participant = store.getSession(sid)!.participants.find(p => p.agentId === 'codex')!;
    store.setParticipantCliSessionId(sid, participant.id, 'thread-1');
    store.createSession();
  });
  submit('other');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1][1].resumeSessionId).toBeUndefined();
  act(() => store.switchSession(sid));
  submit('two');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(acquire.mock.calls.map(call => call[1])).toEqual(['codex', 'claude', 'codex']);
  expect(start.mock.calls.map(call => call[0].cliPath)).toEqual(['/test/codex', '/test/claude', '/test/codex']);
  expect(send.mock.calls[2][1].resumeSessionId).toBe('thread-1');
  act(() => store.clearContext());
  submit('fresh');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
  expect(send.mock.calls[3][1].resumeSessionId).toBeUndefined();
});

it('never resumes an unowned thread or starts a stopped turn after an asynchronous flush', async () => {
  const sid = setup();
  const store = useAiStore.getState();
  submit('one');
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0][1].resumeSessionId).toBeUndefined();
  let finish!: () => void;
  flush.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  submit('cancel');
  await act(async () => {
    store.setSessionStreaming(sid, false);
    finish();
  });
  expect(send).toHaveBeenCalledOnce();
});

it('launches the selected native agent without sending or binding an AI message', async () => {
  const { useTerminalStore } = await import('@/store/terminalStore');
  const { useVaultStore } = await import('@/store/vaultStore');
  const config = useAiConfigStore.getState();
  config.setAgentPreference('codex', { surface: 'terminal' });
  useVaultStore.setState({ currentVault: { id: 'test', name: 'Test', providerType: 'tauri', basePath: '/my workspace' } });
  const sid = setup();
  fireEvent.click(screen.getByTitle('Claude Code'));
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '在终端打开 Codex' }));
  const terminal = useTerminalStore.getState().sessions.at(-1);
  expect(terminal?.launch).toEqual({ title: 'Codex', executable: '/test/codex', args: [], cwd: '/my workspace' });
  expect(useAiStore.getState().getSession(sid)?.messages).toHaveLength(0);
  expect(acquire).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  useTerminalStore.setState({ sessions: [], activeId: null });
  useVaultStore.setState({ currentVault: null });
});

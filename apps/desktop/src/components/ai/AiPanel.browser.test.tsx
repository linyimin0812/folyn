import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAiStore } from '@/store/aiStore';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useBrowserTurn } from '@/store/browserTurnStore';
import { AiPanel } from './AiPanel';

const { invoke, send } = vi.hoisted(() => ({ invoke: vi.fn(), send: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke, convertFileSrc: vi.fn() }));
vi.mock('@/services/cliSessions', () => ({
  releaseParticipants: vi.fn(), releaseParticipant: vi.fn(), cancelAdapterTurn: vi.fn(),
  cancelParticipants: vi.fn().mockResolvedValue(undefined),
  ensureCollabBridge: vi.fn().mockResolvedValue(undefined),
  supportsAgentCollab: () => false,
  getAdapterForParticipant: () => ({
    id: 'claude', start: vi.fn(), send, onEvent: vi.fn(), offEvent: vi.fn(),
  }),
}));
vi.mock('@/services/editorIoService', () => ({
  flushAutoSaves: vi.fn(), checkDiskChanges: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./VoiceInputButton', () => ({ VoiceInputButton: () => null }));

afterEach(() => {
  cleanup();
  useBrowserTurn.setState({ turn: null });
  useAiStore.setState({ sessions: [], activeSessionId: null });
  vi.restoreAllMocks();
});

it('consumes the browser checkbox on send, with no grant on the following turn', async () => {
  Element.prototype.scrollIntoView ??= () => {};
  invoke.mockImplementation(async cmd => cmd === 'start_browser_turn' ? 'http://127.0.0.1:4567/mcp' : undefined);
  useAiConfigStore.setState({ cliAdapter: 'claude', cliPaths: { claude: '/test/claude' } });
  const sid = useAiStore.getState().createSession();
  useAiStore.getState().setSessionMode(sid, 'agent');
  send.mockImplementation(async () => useAiStore.getState().setSessionStreaming(sid, false));
  render(<AiPanel embedded />);
  const checkbox = () => screen.getByRole('checkbox', { name: '本轮允许使用内置浏览器' }) as HTMLInputElement;
  expect(checkbox().checked).toBe(false);
  fireEvent.click(checkbox());
  const submit = (text: string) => {
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };
  submit('open example');
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0][1].browser.endpoint).toBe('http://127.0.0.1:4567/mcp');
  await waitFor(() => expect(useBrowserTurn.getState().turn).toBeNull());
  expect(checkbox().checked).toBe(false);
  submit('another message');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1][1].browser).toBeUndefined();
});

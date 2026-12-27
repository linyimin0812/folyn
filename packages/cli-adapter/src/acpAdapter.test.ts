import { beforeEach, expect, it, vi } from 'vitest';
import { AcpAdapter } from './acpAdapter';
import type { CliStreamEvent } from './types';

const create = vi.hoisted(() => vi.fn());
vi.mock('./agentProcess', () => ({ openAgent: create }));

function agent() {
  let line!: (value: string) => void;
  const records: { method: string; params: unknown; result?: unknown }[] = [];
  const emit = (message: object) => line(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const update = (sessionId: string, text: string) => emit({ method: 'session/update', params: {
    sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
  } });
  let pendingId: number | undefined;
  const kill = vi.fn(async () => {});
  const write = async (bytes: string) => {
    const request = JSON.parse(bytes);
    records.push(request);
    const { method, id } = request;
    if (method === 'initialize') emit({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    if (method === 'session/new') emit({ id, result: { sessionId: 'new' } });
    if (method === 'session/load') {
      update('old', 'history');
      emit({ id, result: {} });
    }
    if (method === 'session/cancel') emit({ id: pendingId, result: { stopReason: 'cancelled' } });
    if (method === 'session/prompt') {
      if (request.params.prompt[0].text === 'hold') { pendingId = id; return; }
      update('different', 'wrong');
      update(request.params.sessionId, '你好');
      emit({ id, result: { stopReason: 'end_turn' } });
    }
  };
  create.mockImplementation(async (_, cb) => {
    line = cb;
    return { write, kill, idle: vi.fn() };
  });
  const authorize = vi.fn(async () => true);
  const adapter = new AcpAdapter('custom-test', 'Demo', ['--acp', "a'b"], authorize);
  const events: CliStreamEvent[] = [];
  adapter.onEvent(event => events.push(event));
  return { adapter, events, records, kill, emit, authorize };
}

beforeEach(() => { vi.clearAllMocks(); });
const config = { workingDir: '/vault', cliPath: '/opt/My Agent' };

it('reuses the session over ACP stdio, isolates updates and never puts prompts in argv', async () => {
  const { adapter, events, records, kill } = agent();
  await adapter.start(config);
  await adapter.send('private input');
  await adapter.start(config);
  await adapter.send('two', { resumeSessionId: 'new' });
  expect(records.map(r => r.method)).toEqual(['initialize', 'session/new', 'session/prompt', 'session/prompt']);
  expect(events.map(e => e.type)).toEqual(['session_id', 'text', 'done', 'text', 'done']);
  expect(events[1].content).toBe('你好');
  expect(JSON.stringify(create.mock.calls)).not.toContain('private input');
  await adapter.stop();
  expect(kill).toHaveBeenCalledOnce();
});

it('does not duplicate replayed history and safely cancels an unfinished turn', async () => {
  const { adapter, events, records, kill, emit, authorize } = agent();
  await adapter.start(config);
  const pending = adapter.send('hold', { resumeSessionId: 'old' });
  await vi.waitFor(() => expect(records.at(-1)?.method).toBe('session/prompt'));
  emit({ id: 42, method: 'session/request_permission', params: {
    sessionId: 'old', toolCall: { toolCallId: 't', title: 'read' },
    options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'once', name: 'Once', kind: 'allow_once' }],
  } });
  await vi.waitFor(() => expect(records.at(-1)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } }));
  expect(authorize).toHaveBeenCalledWith('read');
  await adapter.stop();
  await pending;
  expect(kill).toHaveBeenCalledOnce();
  expect(events.map(e => e.type)).toEqual(['session_id', 'done']);
  expect(adapter.isRunning()).toBe(false);
});

it('uses ACP cancellation and sends a follow-up on the same connection', async () => {
  const { adapter, records, kill } = agent();
  await adapter.start(config);
  const pending = adapter.send('hold');
  await vi.waitFor(() => expect(records.at(-1)?.method).toBe('session/prompt'));
  await adapter.cancel();
  await pending;
  expect(records.at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 'new' } });
  await adapter.send('again', { resumeSessionId: 'new' });
  expect(create).toHaveBeenCalledOnce();
  expect(kill).not.toHaveBeenCalled();
  await adapter.stop();
});

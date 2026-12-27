import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliStreamEvent } from '@folyn/cli-adapter';
import { useAiStore } from '@/store/aiStore';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useVaultStore } from '@/store/vaultStore';
import { dispatchParallel, handoffConversation, runAgentTurn } from './agentTurns';

type Handler = (event: CliStreamEvent) => void;
type CollabHandler = (tool: string, args: Record<string, unknown>) => Promise<string>;

const { adapters, collabHandlers } = vi.hoisted(() => ({
  adapters: new Map<string, {
    id: string;
    start: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    onEvent: ReturnType<typeof vi.fn>;
    offEvent: ReturnType<typeof vi.fn>;
    emit: (event: CliStreamEvent) => void;
  }>(),
  collabHandlers: new Map<string, CollabHandler>(),
}));

vi.mock('@/services/cliSessions', () => ({
  getAdapterForParticipant: (participantId: string, agentId: string) => {
    let adapter = adapters.get(agentId);
    if (!adapter) {
      let handler: Handler | undefined;
      adapter = {
        id: agentId,
        start: vi.fn().mockResolvedValue(undefined),
        send: vi.fn().mockResolvedValue(undefined),
        cancel: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        onEvent: vi.fn((next: Handler) => { handler = next; }),
        offEvent: vi.fn(() => { handler = undefined; }),
        emit: (event: CliStreamEvent) => handler?.(event),
      };
      adapters.set(agentId, adapter);
    }
    return adapter;
  },
  ensureCollabBridge: vi.fn(async (participantId: string, _agentId: string, handler: CollabHandler) => {
    collabHandlers.set(participantId, handler);
    return { endpoint: 'http://127.0.0.1:9999/mcp', token: 'collab-token' };
  }),
  supportsAgentCollab: () => true,
  releaseParticipants: vi.fn().mockResolvedValue(undefined),
  releaseParticipant: vi.fn().mockResolvedValue(undefined),
  cancelParticipants: vi.fn().mockResolvedValue(undefined),
  cancelAdapterTurn: vi.fn().mockResolvedValue(undefined),
}));

function adapterFor(agentId: string) {
  const adapter = adapters.get(agentId);
  if (!adapter) throw new Error(`adapter not created: ${agentId}`);
  return adapter;
}

beforeEach(() => {
  adapters.clear();
  collabHandlers.clear();
  useAiConfigStore.setState({
    cliAdapter: 'claude',
    cliPaths: { claude: '/test/claude', codex: '/test/codex', gemini: '/test/gemini' },
  });
  useAiStore.setState({ sessions: [], activeSessionId: null, inputMode: 'agent' });
  useVaultStore.setState({ currentVault: null, activeVaultId: null } as never);
});

afterEach(() => {
  vi.clearAllMocks();
});

function seedSession() {
  const sid = useAiStore.getState().createSession();
  useAiStore.getState().setSessionMode(sid, 'agent');
  return sid;
}

describe('runAgentTurn', () => {
  it('streams events into a per-participant assistant message and tracks the turn', async () => {
    const sid = seedSession();
    const adapter = {
      ...(() => {
        let handler: Handler | undefined;
        return {
          id: 'claude',
          start: vi.fn().mockResolvedValue(undefined),
          send: vi.fn(async () => {
            handler?.({ type: 'text', content: 'hello' });
            handler?.({ type: 'session_id', sessionId: 'thread-1' });
          }),
          cancel: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn().mockResolvedValue(undefined),
          onEvent: vi.fn((next: Handler) => { handler = next; }),
          offEvent: vi.fn(() => { handler = undefined; }),
          emit: (event: CliStreamEvent) => handler?.(event),
        };
      })(),
    };
    adapters.set('claude', adapter);
    const result = await runAgentTurn({ sessionId: sid, agentId: 'claude', prompt: 'hi', mode: 'agent' });
    expect(result.text).toBe('hello');
    expect(result.error).toBeUndefined();
    const session = useAiStore.getState().getSession(sid)!;
    expect(session.messages).toHaveLength(1);
    expect(session.messages[0]).toMatchObject({
      role: 'assistant', content: 'hello', cliAdapter: 'claude', turnStatus: 'done',
    });
    expect(session.participants[0]).toMatchObject({ agentId: 'claude', cliSessionId: 'thread-1' });
    expect(session.isStreaming).toBe(false);
    expect(session.activeTurns).toEqual([]);
    expect(adapter.start).toHaveBeenCalledWith(expect.objectContaining({
      cliPath: '/test/claude', sessionId: session.participants[0].id,
    }));
  });

  it('rejects a second concurrent turn for the same participant', async () => {
    const sid = seedSession();
    const participant = useAiStore.getState().ensureParticipant(sid, 'claude')!;
    const messageId = useAiStore.getState().addMessage('assistant', '', sid, undefined, undefined, undefined, 'agent', 'claude', participant.id)!;
    useAiStore.getState().beginTurn(sid, messageId);
    await expect(runAgentTurn({ sessionId: sid, agentId: 'claude', prompt: 'hi', mode: 'agent' }))
      .rejects.toThrow(/already responding/);
  });

  it('surfaces send failures as an error turn', async () => {
    const sid = seedSession();
    const adapter = {
      id: 'claude', start: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockRejectedValue(new Error('boom')), cancel: vi.fn(), stop: vi.fn(),
      onEvent: vi.fn(), offEvent: vi.fn(), emit: vi.fn(),
    };
    adapters.set('claude', adapter);
    const result = await runAgentTurn({ sessionId: sid, agentId: 'claude', prompt: 'hi', mode: 'agent' });
    expect(result.error).toBe('boom');
    const message = useAiStore.getState().getSession(sid)!.messages[0];
    expect(message.turnStatus).toBe('error');
    expect(message.content).toContain('boom');
    expect(useAiStore.getState().getSession(sid)!.isStreaming).toBe(false);
  });
});

describe('handoffConversation', () => {
  it('sends the transcript to the target agent as a visible turn', async () => {
    const sid = seedSession();
    const store = useAiStore.getState();
    store.ensureParticipant(sid, 'claude');
    store.addMessage('user', '请分析这个问题', sid, undefined, undefined, undefined, 'agent');
    store.addMessage('assistant', '初步结论是 A', sid, undefined, undefined, undefined, 'agent', 'claude');
    const codex = {
      id: 'codex', start: vi.fn().mockResolvedValue(undefined),
      send: vi.fn(async () => { adapterFor('codex').emit({ type: 'text', content: '已接手' }); }),
      cancel: vi.fn(), stop: vi.fn(), onEvent: vi.fn(), offEvent: vi.fn(), emit: vi.fn(),
    };
    let handler: Handler | undefined;
    codex.onEvent.mockImplementation((next: Handler) => { handler = next; });
    codex.emit = (event: CliStreamEvent) => handler?.(event);
    adapters.set('codex', codex);
    await handoffConversation(sid, 'codex');
    const prompt = codex.send.mock.calls[0][0] as string;
    expect(prompt).toContain('请分析这个问题');
    expect(prompt).toContain('初步结论是 A');
    const session = useAiStore.getState().getSession(sid)!;
    expect(session.participants.map((p) => p.agentId)).toEqual(['claude', 'codex']);
    expect(session.messages.at(-2)?.content).toContain('转交给 Codex');
    expect(session.messages.at(-1)).toMatchObject({ content: '已接手', cliAdapter: 'codex', turnStatus: 'done' });
  });
});

describe('dispatchParallel', () => {
  it('runs all targets concurrently into separate messages and shares prior context', async () => {
    const sid = seedSession();
    useAiStore.getState().addMessage('user', '之前的讨论', sid, undefined, undefined, undefined, 'agent');
    const resolvers: Array<() => void> = [];
    const make = (agentId: string, reply: string) => {
      let handler: Handler | undefined;
      const adapter = {
        id: agentId, start: vi.fn().mockResolvedValue(undefined),
        send: vi.fn(() => new Promise<void>((resolve) => {
          resolvers.push(() => { handler?.({ type: 'text', content: reply }); resolve(); });
        })),
        cancel: vi.fn(), stop: vi.fn(),
        onEvent: vi.fn((next: Handler) => { handler = next; }),
        offEvent: vi.fn(() => { handler = undefined; }),
        emit: (event: CliStreamEvent) => handler?.(event),
      };
      adapters.set(agentId, adapter);
      return adapter;
    };
    const claude = make('claude', 'claude review');
    const codex = make('codex', 'codex review');
    const pending = dispatchParallel(sid, ['claude', 'codex'], '评审方案 X', { text: '评审方案 X' });
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    let session = useAiStore.getState().getSession(sid)!;
    expect(session.activeTurns).toHaveLength(2);
    expect(session.isStreaming).toBe(true);
    expect(session.messages.filter((m) => m.role === 'user')).toHaveLength(2);
    expect(session.messages.filter((m) => m.role === 'assistant')).toHaveLength(2);
    expect(session.messages.filter((m) => m.role === 'assistant').every((m) => m.turnStatus === 'streaming')).toBe(true);
    for (const resolve of resolvers) resolve();
    await pending;
    session = useAiStore.getState().getSession(sid)!;
    expect(session.isStreaming).toBe(false);
    const assistants = session.messages.filter((m) => m.role === 'assistant');
    expect(assistants.map((m) => m.cliAdapter).sort()).toEqual(['claude', 'codex']);
    expect(assistants.map((m) => m.content).sort()).toEqual(['claude review', 'codex review']);
    expect(claude.send.mock.calls[0][0]).toContain('之前的讨论');
    expect(codex.send.mock.calls[0][0]).toContain('之前的讨论');
  });
});

describe('agent-to-agent dispatch bridge', () => {
  it('lets one agent dispatch a visible turn to another and returns its reply', async () => {
    const sid = seedSession();
    const claudeParticipant = useAiStore.getState().ensureParticipant(sid, 'claude')!;
    let claudeHandler: Handler | undefined;
    let claudeReply = '';
    const claude = {
      id: 'claude', start: vi.fn().mockResolvedValue(undefined),
      send: vi.fn(async () => {
        const handler = collabHandlers.get(claudeParticipant.id)!;
        const listed = await handler('list_agents', {});
        expect(JSON.parse(listed).map((a: { id: string }) => a.id)).toEqual(expect.arrayContaining(['claude', 'codex']));
        claudeReply = await handler('dispatch_agent', { agent: 'codex', prompt: '帮我评审' });
        claudeHandler?.({ type: 'text', content: `收到：${claudeReply}` });
      }),
      cancel: vi.fn(), stop: vi.fn(),
      onEvent: vi.fn((next: Handler) => { claudeHandler = next; }),
      offEvent: vi.fn(), emit: vi.fn(),
    };
    let codexHandler: Handler | undefined;
    const codex = {
      id: 'codex', start: vi.fn().mockResolvedValue(undefined),
      send: vi.fn(async () => { codexHandler?.({ type: 'text', content: '评审通过' }); }),
      cancel: vi.fn(), stop: vi.fn(),
      onEvent: vi.fn((next: Handler) => { codexHandler = next; }),
      offEvent: vi.fn(), emit: vi.fn(),
    };
    adapters.set('claude', claude);
    adapters.set('codex', codex);
    await runAgentTurn({ sessionId: sid, agentId: 'claude', prompt: '请找 codex 评审', mode: 'agent' });
    expect(claudeReply).toBe('评审通过');
    const session = useAiStore.getState().getSession(sid)!;
    expect(session.messages.map((m) => [m.role, m.cliAdapter, m.content])).toEqual([
      ['assistant', 'claude', '收到：评审通过'],
      ['user', undefined, expect.stringContaining('Claude Code → Codex')],
      ['assistant', 'codex', '评审通过'],
    ]);
    expect(codex.send.mock.calls[0][0]).toContain('帮我评审');
  });

  it('rejects self-dispatch while responding', async () => {
    const sid = seedSession();
    const participant = useAiStore.getState().ensureParticipant(sid, 'claude')!;
    const claude = {
      id: 'claude', start: vi.fn().mockResolvedValue(undefined),
      send: vi.fn(async () => {
        const handler = collabHandlers.get(participant.id)!;
        await expect(handler('dispatch_agent', { agent: 'claude', prompt: 'x' })).rejects.toThrow(/currently responding/);
      }),
      cancel: vi.fn(), stop: vi.fn(), onEvent: vi.fn(), offEvent: vi.fn(), emit: vi.fn(),
    };
    adapters.set('claude', claude);
    await runAgentTurn({ sessionId: sid, agentId: 'claude', prompt: 'hi', mode: 'agent' });
    expect(claude.send).toHaveBeenCalledOnce();
  });
});

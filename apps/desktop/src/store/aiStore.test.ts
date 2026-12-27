import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useAiStore, type AiSession } from './aiStore';
import { useAiConfigStore } from './aiConfigStore';
import { useVaultStore } from './vaultStore';
import type { FileChange } from '@folyn/cli-adapter';

// Stub persistence so store actions don't touch the Tauri FS session store.
vi.mock('./aiSessionPersistence', () => ({
  persistAiState: vi.fn(),
  saveAllSessions: vi.fn(async () => {}),
  loadSessionsFromDisk: vi.fn(async () => {}),
  setSuppressPersist: vi.fn(),
  setupPersistSubscription: vi.fn(),
  debouncedPersist: vi.fn(),
}));

// Stub file watcher suppression (called from addFileChange).
vi.mock('@/utils/fileWatcher', () => ({
  suppressWatcherFor: vi.fn(),
  startVaultWatcher: vi.fn(async () => {}),
  stopVaultWatcher: vi.fn(async () => {}),
  pauseWatcher: vi.fn(),
  resumeWatcher: vi.fn(),
}));

// Stub file-change appliers so we can assert the store wires their results.
vi.mock('./aiFileChangeActions', () => ({
  applyAcceptChange: vi.fn(),
  applyRejectChange: vi.fn(),
}));

// Stub on-disk provider config writes — setSessionPair calls setChatProvider
// which fire-and-forgets a providerConfigStorage write that would otherwise
// hit Tauri's homeDir() (ReferenceError in node test env).
vi.mock('@/services/providers/providerConfigStorage', () => ({
  providerConfigStorage: {
    setCustomerProvider: vi.fn(async () => {}),
    setProviderSettings: vi.fn(async () => {}),
    removeCustomerProvider: vi.fn(async () => {}),
    removeProviderSettings: vi.fn(async () => {}),
    getCustomerProviders: vi.fn(async () => ({})),
    getProviderSettings: vi.fn(async () => ({})),
    patchProviderSettings: vi.fn(async () => {}),
  },
}));

import { applyAcceptChange, applyRejectChange } from './aiFileChangeActions';

function makeFileChange(path: string): FileChange {
  return { path, oldContent: 'old', newContent: 'new', status: 'pending', createdAt: Date.now() };
}

function seedSession(overrides: Partial<AiSession> = {}): AiSession {
  const base: AiSession = {
    id: 's1',
    title: '新会话',
    messages: [],
    fileChanges: [],
    participants: [],
    activeTurns: [],
    isStreaming: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
  useAiStore.setState({ sessions: [base], activeSessionId: base.id });
  return base;
}

beforeEach(() => {
  useAiStore.setState({ sessions: [], activeSessionId: null, inputMode: 'agent', pendingFileAttachments: [] });
  useVaultStore.setState({ activeVaultId: null, currentVault: null } as never);
  vi.clearAllMocks();
});

describe('useAiStore.createSession / switchSession / getActiveSession', () => {
  it('creates a session, makes it active, and returns its id', () => {
    const id = useAiStore.getState().createSession();
    const sessions = useAiStore.getState().sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe(id);
    expect(useAiStore.getState().activeSessionId).toBe(id);
    expect(useAiStore.getState().getActiveSession()?.id).toBe(id);
  });

  it('switchSession changes the active session', () => {
    useAiStore.setState({
      sessions: [
        { id: 'a', title: 'a', messages: [], fileChanges: [], participants: [], activeTurns: [], isStreaming: false, createdAt: 1, updatedAt: 1 },
        { id: 'b', title: 'b', messages: [], fileChanges: [], participants: [], activeTurns: [], isStreaming: false, createdAt: 2, updatedAt: 2 },
      ],
      activeSessionId: 'a',
    });
    useAiStore.getState().switchSession('b');
    expect(useAiStore.getState().activeSessionId).toBe('b');
  });

  it('getActiveSession returns undefined when none is active', () => {
    expect(useAiStore.getState().getActiveSession()).toBeUndefined();
  });
});

describe('useAiStore.deleteSession', () => {
  it('removes the session and falls back to the first remaining one', () => {
    useAiStore.setState({
      sessions: [
        { id: 'a', title: 'a', messages: [], fileChanges: [], participants: [], activeTurns: [], isStreaming: false, createdAt: 1, updatedAt: 1 },
        { id: 'b', title: 'b', messages: [], fileChanges: [], participants: [], activeTurns: [], isStreaming: false, createdAt: 2, updatedAt: 2 },
      ],
      activeSessionId: 'a',
    });
    useAiStore.getState().deleteSession('a');
    const s = useAiStore.getState();
    expect(s.sessions.map((x) => x.id)).toEqual(['b']);
    expect(s.activeSessionId).toBe('b');
  });

  it('clears activeSessionId when deleting the last session', () => {
    seedSession();
    useAiStore.getState().deleteSession('s1');
    expect(useAiStore.getState().sessions).toEqual([]);
    expect(useAiStore.getState().activeSessionId).toBeNull();
  });

  it('refuses to delete a streaming session', () => {
    seedSession({ isStreaming: true });
    useAiStore.getState().deleteSession('s1');
    expect(useAiStore.getState().sessions).toHaveLength(1);
  });
});

describe('useAiStore message actions', () => {
  it('addMessage appends a message and derives the title from the first user message', () => {
    seedSession();
    useAiStore.getState().addMessage('user', 'How do I center a div?');
    const s = useAiStore.getState().getActiveSession()!;
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0].role).toBe('user');
    expect(s.title).toBe('How do I center a di');
  });

  it('addMessage is a no-op without an active session', () => {
    useAiStore.getState().addMessage('user', 'x');
    expect(useAiStore.getState().sessions).toEqual([]);
  });

  it('addMessage forwards attachments onto the message', () => {
    seedSession();
    useAiStore.getState().addMessage('user', 'see this', undefined, [{ name: 'f', path: 'p', type: 'file' }]);
    const msg = useAiStore.getState().getActiveSession()!.messages[0];
    expect(msg.attachments).toHaveLength(1);
  });

  it('setUserMessageAttachments patches the most recent user message with real paths', () => {
    seedSession();
    const sid = useAiStore.getState().getActiveSession()!.id;
    useAiStore.getState().addMessage('user', 'see this', sid, [
      { name: 'pic.png', path: '', type: 'image', previewUrl: 'blob:dead' },
    ]);
    useAiStore.getState().addMessage('assistant', 'ok', sid);
    // AiPanel calls this after saveBlobs so the persisted message carries the
    // on-disk path (blob preview URLs die with the page).
    useAiStore.getState().setUserMessageAttachments(sid, [
      { name: 'pic.png', path: '/work/.folyn-tmp/pic.png', type: 'image' },
    ]);
    const session = useAiStore.getState().getActiveSession()!;
    const userMsgs = session.messages.filter((m) => m.role === 'user');
    expect(userMsgs[userMsgs.length - 1].attachments).toEqual([
      { name: 'pic.png', path: '/work/.folyn-tmp/pic.png', type: 'image' },
    ]);
  });

  // PR4 of the chatModel refactor: addMessage tags assistant messages with
  // the (provider, model) pair at creation time. The tag survives subsequent
  // appendToLastMessage/appendThinking/addToolCall/completeToolCall calls
  // because those spread `...last` — verified by the streaming-tag test below.
  it('addMessage tags an assistant message with provider+model when passed', () => {
    seedSession();
    useAiStore.getState().addMessage('assistant', 'hi', undefined, undefined, 'openai', 'gpt-4o');
    const msg = useAiStore.getState().getActiveSession()!.messages[0];
    expect(msg.provider).toBe('openai');
    expect(msg.model).toBe('gpt-4o');
  });

  it('addMessage leaves provider/model undefined when no pair is passed (legacy path)', () => {
    seedSession();
    useAiStore.getState().addMessage('assistant', 'hi');
    const msg = useAiStore.getState().getActiveSession()!.messages[0];
    expect(msg.provider).toBeUndefined();
    expect(msg.model).toBeUndefined();
  });

  it('addMessage tags a message with mode when passed (persists across restart)', () => {
    seedSession();
    useAiStore.getState().addMessage('user', 'in agent mode', undefined, undefined, undefined, undefined, 'agent');
    const msg = useAiStore.getState().getActiveSession()!.messages[0];
    expect(msg.mode).toBe('agent');
  });

  it('appendMessageText targets one assistant message and preserves its tags', () => {
    seedSession();
    const sid = 's1';
    const first = useAiStore.getState().addMessage('assistant', 'Hello', sid, undefined, 'anthropic', 'claude-sonnet-4-6')!;
    const second = useAiStore.getState().addMessage('assistant', 'Other', sid)!;
    useAiStore.getState().appendMessageText(sid, first, ' world');
    const msgs = useAiStore.getState().getSession(sid)!.messages;
    expect(msgs.find((m) => m.id === first)).toMatchObject({
      content: 'Hello world', provider: 'anthropic', model: 'claude-sonnet-4-6',
    });
    expect(msgs.find((m) => m.id === second)!.content).toBe('Other');
  });

  it('appendMessageThinking and images target a specific message', () => {
    seedSession();
    const id = useAiStore.getState().addMessage('assistant', 'x')!;
    useAiStore.getState().appendMessageThinking('s1', id, 'reasoning');
    useAiStore.getState().appendMessageImage('s1', id, { data: 'img', mediaType: 'image/png' });
    const msg = useAiStore.getState().getActiveSession()!.messages[0];
    expect(msg.thinking).toBe('reasoning');
    expect(msg.images).toEqual([{ data: 'img', mediaType: 'image/png', atOffset: 1 }]);
  });

  it('addMessageToolCall / completeMessageToolCall track a tool call lifecycle', () => {
    seedSession();
    const id = useAiStore.getState().addMessage('assistant', 'running')!;
    useAiStore.getState().addMessageToolCall('s1', id, 'tc1', 'search', { q: 'x' });
    const tc = useAiStore.getState().getActiveSession()!.messages[0].toolCalls![0];
    expect(tc.status).toBe('running');
    expect(tc.name).toBe('search');

    useAiStore.getState().completeMessageToolCall('s1', id, 'tc1', 'result');
    const done = useAiStore.getState().getActiveSession()!.messages[0].toolCalls![0];
    expect(done.status).toBe('done');
    expect(done.output).toBe('result');
  });

  it('addMessageToolCall dedupes by id when the same tool_start fires twice', () => {
    seedSession();
    const id = useAiStore.getState().addMessage('assistant', 'running')!;
    useAiStore.getState().addMessageToolCall('s1', id, 'tc1', 'search', { q: 'x' });
    useAiStore.getState().addMessageToolCall('s1', id, 'tc1', 'search', { q: 'x' });
    const calls = useAiStore.getState().getActiveSession()!.messages[0].toolCalls!;
    expect(calls).toHaveLength(1);
    expect(calls[0].status).toBe('running');
  });

  it('completeMessageToolCall truncates output longer than 5000 chars', () => {
    seedSession();
    const id = useAiStore.getState().addMessage('assistant', 'x')!;
    useAiStore.getState().addMessageToolCall('s1', id, 'tc1', 't');
    const long = 'a'.repeat(6000);
    useAiStore.getState().completeMessageToolCall('s1', id, 'tc1', long);
    const out = useAiStore.getState().getActiveSession()!.messages[0].toolCalls![0].output!;
    expect(out.length).toBeLessThan(6000);
    expect(out).toContain('输出已截断');
  });
});

describe('useAiStore file-change actions', () => {
  it('addFileChange appends a pending change to the active session', () => {
    seedSession();
    useAiStore.getState().addFileChange(makeFileChange('a.md'));
    const changes = useAiStore.getState().getActiveSession()!.fileChanges;
    expect(changes).toHaveLength(1);
    expect(changes[0].status).toBe('pending');
  });

  it('acceptChange applies the accept result to the active session', () => {
    const session = seedSession({ fileChanges: [makeFileChange('a.md')] });
    const accepted = [{ ...session.fileChanges[0], status: 'accepted' as const }];
    vi.mocked(applyAcceptChange).mockReturnValueOnce({ updatedFileChanges: accepted, newContent: 'new' });

    useAiStore.getState().acceptChange('a.md');

    expect(useAiStore.getState().getActiveSession()!.fileChanges[0].status).toBe('accepted');
  });

  it('acceptChange does not call set when the applier returns the same array', () => {
    const session = seedSession({ fileChanges: [makeFileChange('a.md')] });
    vi.mocked(applyAcceptChange).mockReturnValueOnce({ updatedFileChanges: session.fileChanges, newContent: null });
    const before = useAiStore.getState().getActiveSession()!;
    useAiStore.getState().acceptChange('a.md');
    // Identity unchanged → no state update needed.
    expect(useAiStore.getState().getActiveSession()).toBe(before);
  });

  it('rejectChange applies the reject result to the active session', async () => {
    const session = seedSession({ fileChanges: [makeFileChange('a.md')] });
    const rejected = [{ ...session.fileChanges[0], status: 'rejected' as const }];
    vi.mocked(applyRejectChange).mockResolvedValueOnce(rejected);

    await useAiStore.getState().rejectChange('a.md');

    expect(useAiStore.getState().getActiveSession()!.fileChanges[0].status).toBe('rejected');
  });

  it('acceptAll / rejectAll iterate over pending changes', async () => {
    const session = seedSession({ fileChanges: [makeFileChange('a.md'), makeFileChange('b.md')] });
    vi.mocked(applyAcceptChange).mockImplementation((s, path) => ({
      updatedFileChanges: s.fileChanges.map((c) => (c.path === path ? { ...c, status: 'accepted' as const } : c)),
      newContent: 'new',
    }));
    useAiStore.getState().acceptAll();
    expect(useAiStore.getState().getActiveSession()!.fileChanges.every((c) => c.status === 'accepted')).toBe(true);

    seedSession({ id: 's2', fileChanges: [makeFileChange('c.md')] });
    vi.mocked(applyRejectChange).mockImplementation(async (s, path) =>
      s.fileChanges.map((c) => (c.path === path ? { ...c, status: 'rejected' as const } : c)),
    );
    await useAiStore.getState().rejectAll();
    expect(useAiStore.getState().getActiveSession()!.fileChanges.every((c) => c.status === 'rejected')).toBe(true);
    void session;
  });

  it('acceptChange/rejectChange are no-ops without an active session', async () => {
    useAiStore.getState().acceptChange('a.md');
    await useAiStore.getState().rejectChange('a.md');
    expect(vi.mocked(applyAcceptChange)).not.toHaveBeenCalled();
    expect(vi.mocked(applyRejectChange)).not.toHaveBeenCalled();
  });
});

describe('useAiStore streaming + participants + turns', () => {
  it('setSessionStreaming toggles per-session streaming', () => {
    seedSession();
    useAiStore.getState().setSessionStreaming('s1', true);
    expect(useAiStore.getState().sessions[0].isStreaming).toBe(true);
  });

  it('ensureParticipant reuses the participant for the same agent and selects it', () => {
    seedSession();
    const a = useAiStore.getState().ensureParticipant('s1', 'claude')!;
    const b = useAiStore.getState().ensureParticipant('s1', 'codex')!;
    const again = useAiStore.getState().ensureParticipant('s1', 'claude')!;
    expect(again.id).toBe(a.id);
    expect(b.id).not.toBe(a.id);
    const session = useAiStore.getState().getSession('s1')!;
    expect(session.participants.map((p) => p.agentId)).toEqual(['claude', 'codex']);
    expect(session.activeParticipantId).toBe(a.id);
  });

  it('setParticipantCliSessionId stores the native thread per participant', () => {
    seedSession();
    const a = useAiStore.getState().ensureParticipant('s1', 'claude')!;
    useAiStore.getState().setParticipantCliSessionId('s1', a.id, 'thread-1');
    expect(useAiStore.getState().getSession('s1')!.participants[0].cliSessionId).toBe('thread-1');
  });

  it('beginTurn/endTurn track concurrent turns and streaming state', () => {
    seedSession();
    const sid = 's1';
    const first = useAiStore.getState().addMessage('assistant', '', sid)!;
    const second = useAiStore.getState().addMessage('assistant', '', sid)!;
    useAiStore.getState().beginTurn(sid, first);
    useAiStore.getState().beginTurn(sid, second);
    let session = useAiStore.getState().getSession(sid)!;
    expect(session.isStreaming).toBe(true);
    expect(session.activeTurns).toEqual([first, second]);
    expect(session.messages.every((m) => m.turnStatus === 'streaming')).toBe(true);
    useAiStore.getState().endTurn(sid, first, 'done');
    session = useAiStore.getState().getSession(sid)!;
    expect(session.isStreaming).toBe(true);
    expect(session.messages.find((m) => m.id === first)!.turnStatus).toBe('done');
    useAiStore.getState().endTurn(sid, second, 'error');
    session = useAiStore.getState().getSession(sid)!;
    expect(session.isStreaming).toBe(false);
    expect(session.activeTurns).toEqual([]);
    expect(session.messages.find((m) => m.id === second)!.turnStatus).toBe('error');
  });

  it('setInputMode updates the input mode', () => {
    useAiStore.getState().setInputMode('ask');
    expect(useAiStore.getState().inputMode).toBe('ask');
  });
});

describe('useAiStore.clearMessages + pending attachments', () => {
  it('clearMessages wipes messages, fileChanges, and participants for the active session', () => {
    seedSession({ messages: [{ id: 'm', role: 'user', content: 'x', timestamp: 1 }], fileChanges: [makeFileChange('a.md')], participants: [{ id: 'p', agentId: 'claude', cliSessionId: 'cli' }], activeParticipantId: 'p' });
    useAiStore.getState().clearMessages();
    const s = useAiStore.getState().getActiveSession()!;
    expect(s.messages).toEqual([]);
    expect(s.fileChanges).toEqual([]);
    expect(s.participants).toEqual([]);
    expect(s.activeParticipantId).toBeUndefined();
  });

  it('clearContext drops participant threads + fileChanges but keeps messages and participants', () => {
    seedSession({ messages: [{ id: 'm', role: 'user', content: 'x', timestamp: 1 }], fileChanges: [makeFileChange('a.md')], participants: [{ id: 'p', agentId: 'claude', cliSessionId: 'cli' }], activeParticipantId: 'p' });
    useAiStore.getState().clearContext();
    const s = useAiStore.getState().getActiveSession()!;
    expect(s.messages).toHaveLength(1);
    expect(s.fileChanges).toEqual([]);
    expect(s.participants).toEqual([{ id: 'p', agentId: 'claude', cliSessionId: null }]);
  });

  it('addFileToChat / consumePendingFiles buffer and drain attachments', () => {
    useAiStore.getState().addFileToChat('a.md', 'notes/a.md');
    useAiStore.getState().addFileToChat('b.md', 'notes/b.md');
    expect(useAiStore.getState().pendingFileAttachments).toHaveLength(2);

    const consumed = useAiStore.getState().consumePendingFiles();
    expect(consumed).toHaveLength(2);
    expect(useAiStore.getState().pendingFileAttachments).toEqual([]);

    // Second consume returns empty.
    expect(useAiStore.getState().consumePendingFiles()).toEqual([]);
  });
});

describe('useAiStore.getSession', () => {
  it('retrieves by id, undefined for null/missing', () => {
    expect(useAiStore.getState().getSession(null)).toBeUndefined();
    expect(useAiStore.getState().getSession('nope')).toBeUndefined();
    const id = useAiStore.getState().createSession();
    expect(useAiStore.getState().getSession(id)?.id).toBe(id);
  });
});

// Phase 1: createEmptySession seeds from the most-recent session's pair,
// else firstEnabledPair, else undefined (no global "last used pair" role).
describe('createEmptySession seeds pair (Phase 1)', () => {
  it('copies the most-recent session pair when sessions is non-empty', () => {
    useAiStore.setState({
      sessions: [
        {
          id: 'recent',
          title: 'recent',
          messages: [],
          fileChanges: [],
          participants: [],
          activeTurns: [],
          isStreaming: false,
          createdAt: 2,
          updatedAt: 2,
          provider: 'openai',
          model: 'gpt-4o',
        },
      ],
      activeSessionId: 'recent',
    });
    useAiStore.getState().createSession();
    const sess = useAiStore.getState().getActiveSession();
    expect(sess?.provider).toBe('openai');
    expect(sess?.model).toBe('gpt-4o');
  });

  it('falls back to firstEnabledPair when sessions is empty', () => {
    useAiConfigStore.setState({
      providerSettings: {
        openai: {
          id: 'openai',
          baseUrl: '',
          apiKey: 'sk-x',
          selectedModelIds: ['gpt-4o'],
          enabled: true,
          extra: {},
        },
      },
    });
    useAiStore.getState().createSession();
    const sess = useAiStore.getState().getActiveSession();
    expect(sess?.provider).toBe('openai');
    expect(sess?.model).toBe('gpt-4o');
  });

  it('leaves provider/model undefined when sessions is empty and no provider enabled', () => {
    useAiConfigStore.setState({ providerSettings: {} });
    useAiStore.getState().createSession();
    const sess = useAiStore.getState().getActiveSession();
    expect(sess?.provider).toBeUndefined();
    expect(sess?.model).toBeUndefined();
  });
});

// Phase 1: setSessionPair writes only the session — no global dual-write.
describe('setSessionPair (Phase 1)', () => {
  it('writes session.provider/model without syncing global chatProvider/chatModel', () => {
    useAiConfigStore.setState({ chatProvider: 'anthropic', chatModel: 'claude-sonnet-4-6' });
    const id = useAiStore.getState().createSession();
    useAiStore.getState().setSessionPair(id, { provider: 'openai', model: 'gpt-4o' });
    const sess = useAiStore.getState().getSession(id)!;
    expect(sess.provider).toBe('openai');
    expect(sess.model).toBe('gpt-4o');
    // Global "last used pair" role dropped — chatProvider/chatModel now only
    // track the settings UI selection and stay untouched on session-pair write.
    expect(useAiConfigStore.getState().chatProvider).toBe('anthropic');
    expect(useAiConfigStore.getState().chatModel).toBe('claude-sonnet-4-6');
  });

  it('is a no-op for an unknown session id', () => {
    useAiConfigStore.setState({ chatProvider: 'anthropic', chatModel: 'claude-sonnet-4-6' });
    useAiStore.getState().setSessionPair('nope', { provider: 'openai', model: 'gpt-4o' });
    expect(useAiConfigStore.getState().chatProvider).toBe('anthropic');
    expect(useAiConfigStore.getState().chatModel).toBe('claude-sonnet-4-6');
    expect(useAiStore.getState().sessions).toEqual([]);
  });
});

describe('setSessionMode', () => {
  it('writes mode onto the session (persists across restart via existing saveAllSessions)', () => {
    const id = useAiStore.getState().createSession();
    useAiStore.getState().setSessionMode(id, 'agent');
    const sess = useAiStore.getState().getSession(id)!;
    expect(sess.mode).toBe('agent');
  });

  it('is a no-op for an unknown session id', () => {
    useAiStore.getState().setSessionMode('nope', 'agent');
    expect(useAiStore.getState().sessions).toEqual([]);
  });

  it('createEmptySession seeds mode from the most recent session', () => {
    const first = useAiStore.getState().createSession();
    useAiStore.getState().setSessionMode(first, 'ask');
    const second = useAiStore.getState().createSession();
    expect(useAiStore.getState().getSession(second)?.mode).toBe('ask');
  });
});

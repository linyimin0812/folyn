import { beforeEach, expect, it, vi } from 'vitest';
import { createAdapter } from './registry';
import type { CliStreamEvent } from './types';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
beforeEach(() => { invoke.mockReset(); });

async function setup(id: string) {
  const approve = vi.fn(async () => true);
  const adapter = createAdapter(id, approve);
  const events: CliStreamEvent[] = [];
  adapter.onEvent(e => events.push(e));
  await adapter.start({ cliPath: '/bin/' + id, workingDir: '/my vault', sessionId: 'chat' });
  const writes: Record<string, any>[] = [];
  const launches: Record<string, any>[] = [];
  const killed: number[] = [];
  const pipe = (kind: string, line: string, pid = launches.length) => launches[pid - 1].output.onmessage([kind, line]);
  const out = (value: object, pid?: number) => pipe('stdout', JSON.stringify(value) + '\n', pid);
  invoke.mockImplementation(async (method, args) => {
    if (method === 'agent_open') return launches.push(args);
    if (method === 'agent_close') killed.push(args.pid);
    if (method === 'agent_write') {
      const obj = JSON.parse(args.data);
      writes.push(obj);
      if (obj.request_id === 'init') out({ type: 'control_response', response: { request_id: 'init', subtype: 'success' } });
      if (obj.method === 'initialize') out({ id: obj.id, result: {} });
      if (obj.method?.startsWith('thread/')) out({ id: obj.id, result: {
        thread: { id: obj.params.threadId ?? 'thread' }, sandbox: { type: 'readOnly' },
      } });
      if (obj.method === 'turn/start') out({ id: obj.id, result: { turn: { id: 'turn-' + obj.id } } });
    }
  });
  const wait = async (count: number) => vi.waitFor(() => expect(writes.length).toBeGreaterThanOrEqual(count), { interval: 1 });
  return { adapter, approve, launches, writes, events, out, pipe, wait, killed };
}

it('keeps Claude alive, filters diagnostics and deduplicates partial and final text', async () => {
  const { adapter, events, pipe, out, launches, wait, writes } = await setup('claude');
  const first = adapter.send('private');
  await wait(2);
  expect(launches[0].args).not.toContain('private');
  expect(writes[1].message.content).toBe('private');
  pipe('stderr', '[claude-code:unrecognized_model] {"model":"custom"}');
  pipe('stderr', 'Warning: telemetry unavailable');
  out({ type: 'system', subtype: 'init', session_id: 'abc' });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } });
  out({ type: 'result', result: 'Hello' });
  await first;
  const next = adapter.send('again', { resumeSessionId: 'abc' });
  await wait(3);
  out({ type: 'result', is_error: true, result: 'access denied' });
  await next;
  expect(events).toEqual([{ type: 'session_id', sessionId: 'abc' }, { type: 'text', content: 'Hello' },
    { type: 'done' }, { type: 'error', content: 'access denied' }, { type: 'done' }]);
  expect(launches).toHaveLength(1);
  expect(writes.at(-1)?.session_id).toBe('abc');
  expect(invoke).toHaveBeenCalledWith('agent_idle', { id: 'chat', pid: 1 });
});

it('surfaces the real failure on early exit and safely reconnects', async () => {
  const { adapter, events, pipe, out, launches, wait } = await setup('claude');
  const sent = adapter.send('hello');
  await wait(2);
  pipe('stderr', '[claude-code:unrecognized_model] {"model":"custom"}');
  pipe('stderr', 'Authentication failed');
  pipe('exit', 'exit status: 1');
  await sent;
  expect(events).toEqual([{ type: 'error', content: 'Authentication failed' }, { type: 'done' }]);
  const next = adapter.send('retry', { resumeSessionId: 'mine' });
  await wait(4);
  expect(launches[1].args.slice(-2)).toEqual(['--resume', 'mine']);
  out({ type: 'result' });
  await next;
});

it('interrupts without destroying Claude, and ignores interrupted content', async () => {
  const { adapter, events, out, launches, wait, writes, killed } = await setup('claude');
  const sent = adapter.send('go');
  await wait(2);
  out({ type: 'system', subtype: 'init', session_id: 'abc' });
  const cancel = adapter.cancel();
  await wait(3);
  expect(writes[2].request.subtype).toBe('interrupt');
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'late' }] } });
  out({ type: 'result', is_error: true });
  await Promise.all([sent, cancel]);
  const next = adapter.send('continue');
  await wait(4);
  out({ type: 'result' });
  await next;
  expect(launches).toHaveLength(1);
  expect(events).toEqual([{ type: 'session_id', sessionId: 'abc' }, { type: 'done' }, { type: 'done' }]);
  expect(killed).toEqual([]);
  await adapter.stop();
  expect(killed).toEqual([1]);
});

it('denies Claude Ask permissions without prompting and allows a confirmed Agent tool once', async () => {
  const { adapter, out, wait, writes, approve } = await setup('claude');
  for (const [index, permissionMode] of (['plan', 'default'] as const).entries()) {
    const sent = adapter.send('go', { permissionMode });
    await wait(index * 3 + 2);
    out({ type: 'control_request', request_id: 'tool', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { path: 'x' } } });
    await wait(index * 3 + 3);
    expect(writes.at(-1)?.response.response.behavior).toBe(index ? 'allow' : 'deny');
    out({ type: 'result' });
    await sent;
  }
  expect(approve).toHaveBeenCalledOnce();
});

it('kills a pending spawn and discards stale events', async () => {
  const { adapter, events, out, killed } = await setup('claude');
  const sent = adapter.send('go');
  await adapter.stop();
  await sent;
  out({ type: 'result', is_error: true });
  expect(killed).toEqual([1]);
  expect(events).toEqual([{ type: 'done' }]);
});

it('isolates a single browser grant even when resuming the same conversation', async () => {
  const { adapter, out, launches, killed, wait } = await setup('claude');
  const grant = { token: 'secret', endpoint: 'http://127.0.0.1:1234/mcp' };
  for (const [index, browser] of [undefined, grant, undefined].entries()) {
    const sent = adapter.send('open', { browser, resumeSessionId: 'abc' });
    await wait((index + 1) * 2);
    out({ type: 'system', subtype: 'init', session_id: 'abc' });
    out({ type: 'result' });
    await sent;
  }
  expect(launches.map(l => l.browserToken)).toEqual([undefined, grant.token, undefined]);
  expect(JSON.stringify(launches.map(l => l.args))).not.toContain(grant.token);
  expect(killed).toEqual([1, 2]);
});

it('uses one Codex thread for two turns and drops foreign, stale and duplicate output', async () => {
  const { adapter, events, out, launches, wait, writes } = await setup('codex');
  const first = adapter.send('test');
  await wait(4);
  expect(writes.map(w => w.method)).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start']);
  const p = { threadId: 'thread', turnId: 'turn-3', itemId: 'item' };
  out({ method: 'item/agentMessage/delta', params: { ...p, threadId: 'other', delta: 'foreign' } });
  out({ method: 'item/agentMessage/delta', params: { ...p, delta: 'ok' } });
  out({ method: 'item/completed', params: { ...p, item: { type: 'agentMessage', id: 'item', text: 'ok' } } });
  out({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn-3', status: 'completed' } } });
  await first;
  const next = adapter.send('two', { resumeSessionId: 'thread' });
  await wait(5);
  out({ method: 'item/agentMessage/delta', params: { ...p, delta: 'stale' } });
  out({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn-4', status: 'failed', error: { message: 'quota' } } } });
  await next;
  expect(launches).toHaveLength(1);
  expect(events).toEqual([{ type: 'session_id', sessionId: 'thread' }, { type: 'text', content: 'ok' },
    { type: 'done' }, { type: 'error', content: 'quota' }, { type: 'done' }]);
});

it('resumes Codex with read-only policy, rejects approvals and targets the current interrupt', async () => {
  const { adapter, out, wait, writes, approve } = await setup('codex');
  const sent = adapter.send('ask', { permissionMode: 'plan', resumeSessionId: 'old' });
  await wait(4);
  expect(writes[2]).toMatchObject({ method: 'thread/resume', params: { threadId: 'old', approvalPolicy: 'never', sandbox: 'read-only' } });
  expect(writes[3].params.sandboxPolicy).toEqual({ type: 'readOnly', networkAccess: false });
  const params = { threadId: 'old', turnId: 'turn-3' };
  out({ id: 89, method: 'item/fileChange/requestApproval', params });
  await wait(5);
  expect(approve).not.toHaveBeenCalled();
  expect(writes[4]).toEqual({ id: 89, result: { decision: 'decline' } });
  const cancel = adapter.cancel();
  await wait(6);
  expect(writes[5]).toMatchObject({ method: 'turn/interrupt', params });
  out({ method: 'turn/completed', params: { threadId: 'old', turn: { id: 'turn-3', status: 'interrupted' } } });
  await Promise.all([sent, cancel]);
});

it('restores Pi by session ID and aborts the active run only', async () => {
  const { adapter, wait, launches, out, writes } = await setup('pi');
  const sent = adapter.send('one', { resumeSessionId: 'old' });
  await wait(1);
  expect(launches[0].args).toContain('old');
  await expect(adapter.send('duplicate')).rejects.toThrow(/busy/);
  const cancel = adapter.cancel();
  await wait(2);
  expect(writes[1]).toEqual({ type: 'abort' });
  out({ type: 'agent_settled' });
  await Promise.all([sent, cancel]);
  const next = adapter.send('two');
  await wait(3);
  out({ type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } });
  await next;
  expect(launches).toHaveLength(1);
});

it('uses ZCode V4 acknowledgements and reads only the matching turn', async () => {
  const { adapter, events, out, launches, wait, writes } = await setup('zcode');
  const sent = adapter.send('ask', { permissionMode: 'plan', resumeSessionId: 'old' });
  await wait(1);
  expect(launches[0].args).toEqual(['app-server', '--stdio']);
  expect(writes[0]).toMatchObject({ method: 'v4/conversation/subscribe', params: { topic: 'conversation/old' } });
  out({ id: writes[0].id, result: { ack: { subscriptionId: 's' } } });
  await wait(2);
  expect(writes[1]).toMatchObject({ method: 'v4/command', params: { type: 'sendText', sessionId: 'old', payload: { mode: 'plan', text: 'ask' } } });
  out({ id: writes[1].id, result: { status: 'accepted' } });
  const header = { rowId: 1, turnId: 't', sourceCommandId: writes[1].id, kind: 'turnHeader' };
  out({ method: 'v4/conversation/frame', params: { kind: 'complete', subscriptionId: 's', frame: {
    subscriptionId: 's', payload: { deltas: [
      { op: 'row.appended', row: { turnId: 'other', kind: 'assistantText', text: 'ignore' } },
      { op: 'row.appended', row: { ...header, state: 'running' } },
      { op: 'row.appended', row: { rowId: 2, turnId: 't', kind: 'assistantText', text: '' } },
      { op: 'row.delta', rowId: 2, path: 'text', append: 'hello' },
      { op: 'row.upserted', row: { ...header, state: 'completedSuccess' } },
    ] },
  } } });
  await sent;
  expect(events).toEqual([{ type: 'text', content: 'hello' }, { type: 'done' }]);
});

it.each(['pi', 'gemini', 'qoder', 'qoder-cn', 'opencode'])('blocks unsupported Ask and browser access before spawning %s', async id => {
  const { adapter, launches } = await setup(id);
  await expect(adapter.send('ask', { permissionMode: 'plan' })).rejects.toThrow();
  await expect(adapter.send('open', { browser: { endpoint: 'unused', token: 'unused' } })).rejects.toThrow();
  expect(launches).toEqual([]);
});

it('settles on spawn failure, then reconnects after a resumable process exits while idle', async () => {
  const { adapter, events, out, launches, pipe, wait } = await setup('claude');
  invoke.mockRejectedValueOnce(new Error('missing binary'));
  await adapter.send('first');
  expect(events.map(e => e.type)).toEqual(['error', 'done']);
  const sent = adapter.send('retry');
  await wait(2);
  out({ type: 'system', subtype: 'init', session_id: 'a' });
  out({ type: 'result' });
  await sent;
  pipe('exit', 'killed while idle');
  const next = adapter.send('continue', { resumeSessionId: 'a' });
  await wait(4);
  expect(launches[1].args.slice(-2)).toEqual(['--resume', 'a']);
  out({ type: 'result' });
  await next;
  expect(events.filter(e => e.type === 'error')).toHaveLength(1);
});

it('falls back to disposal when the provider fails to acknowledge cancellation', async () => {
  const { adapter, wait, killed, events } = await setup('pi');
  const sent = adapter.send('hello');
  await wait(1);
  vi.useFakeTimers();
  try {
    const cancel = adapter.cancel();
    await vi.advanceTimersByTimeAsync(3001);
    await Promise.all([cancel, sent]);
    expect(killed).toEqual([1]);
    expect(events.filter(e => e.type === 'done')).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

it('does not let delayed approval authorize a different Codex turn', async () => {
  const { adapter, approve, out, wait, writes } = await setup('codex');
  let answer!: (allowed: boolean) => void;
  approve.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const sent = adapter.send('first');
  await wait(4);
  out({ method: 'item/commandExecution/requestApproval', id: 89,
    params: { threadId: 'thread', turnId: 'turn-3', command: 'test command' } });
  expect(approve).toHaveBeenCalledWith('test command');
  out({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn-3', status: 'completed' } } });
  await sent;
  const next = adapter.send('next');
  await wait(5);
  answer(true);
  out({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn-4', status: 'completed' } } });
  await next;
  expect(writes.some(message => message.result?.decision === 'accept')).toBe(false);
});

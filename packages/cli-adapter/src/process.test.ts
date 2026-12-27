import { beforeEach, expect, it, vi } from 'vitest';
import { createAdapter } from './registry';
import { listAdapters } from './catalog';
import type { CliStreamEvent } from './types';

const create = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-shell', () => ({ Command: { create } }));
beforeEach(() => { create.mockReset(); });

function processFixture() {
  const child = { kill: vi.fn(async () => {}), write: vi.fn(async (_data: string) => {}) };
  let stdout!: (chunk: string) => void;
  let stderr!: (chunk: string) => void;
  let close!: (payload: { code: number }) => void;
  let error!: (message: string) => void;
  const spawn = vi.fn(async () => child);
  create.mockReturnValueOnce({
    spawn,
    stdout: { on: (_: string, fn: typeof stdout) => { stdout = fn; } },
    stderr: { on: (_: string, fn: typeof stderr) => { stderr = fn; } },
    on: (name: string, fn: typeof close & typeof error) => {
      if (name === 'close') close = fn;
      if (name === 'error') error = fn;
    },
  });
  return {
    child, spawn,
    out: (text: string) => stdout(text),
    err: (text: string) => stderr(text),
    exit: (code = 0) => close({ code }),
    fail: (message: string) => error(message),
  };
}

async function setup(id: string) {
  const adapter = createAdapter(id);
  const events: CliStreamEvent[] = [];
  adapter.onEvent(e => events.push(e));
  await adapter.start({ cliPath: '', workingDir: '/my vault' });
  return { adapter, events };
}

it.each(listAdapters().filter(a => a.id !== 'pi'))('handles fast exit of $id before spawn resolves', async ({ id, sidecar, executable }) => {
  const { adapter, events } = await setup(id);
  const proc = processFixture();
  const sent = adapter.send('hello');
  proc.exit(9);
  await sent;
  expect(create.mock.calls[0][0]).toBe(sidecar);
  expect(create.mock.calls[0][1].at(-1)).toContain(executable);
  expect(events.map(e => e.type)).toEqual(['error', 'done']);
  expect(adapter.isRunning()).toBe(false);
});

it('reads partial records and a final unterminated line, with only one terminal event', async () => {
  const { adapter, events } = await setup('codex');
  const proc = processFixture();
  const sent = adapter.send('test');
  proc.out('noise\n{"type":"thread.star');
  proc.out('ted","thread_id":"old"}\n{"type":"turn.completed"}\n');
  proc.out('{"type":"item.completed","item":{"type":"agent_message","id":"m","text":"hello"}}');
  proc.exit();
  proc.fail('late');
  await sent;
  expect(events).toEqual([{ type: 'session_id', sessionId: 'old' }, { type: 'text', content: 'hello' }, { type: 'done' }]);
  const next = processFixture();
  const again = adapter.send('fresh');
  next.exit();
  await again;
  expect(create.mock.calls[1][1].at(-1)).not.toContain('resume');
});

it('stops a pending spawn and ignores late events even after another turn starts', async () => {
  const { adapter, events } = await setup('claude');
  const proc = processFixture();
  const sent = adapter.send('first');
  const stopped = adapter.stop();
  await Promise.all([sent, stopped]);
  expect(proc.child.kill).toHaveBeenCalledOnce();
  const next = processFixture();
  const again = adapter.send('second');
  proc.err('stale');
  proc.exit(1);
  next.exit();
  await again;
  expect(events.map(e => e.type)).toEqual(['done', 'done']);
});

it('settles spawn and transport failures once', async () => {
  const { adapter, events } = await setup('qoder');
  const proc = processFixture();
  proc.spawn.mockRejectedValueOnce(new Error('missing'));
  await adapter.send('try');
  const next = processFixture();
  const sent = adapter.send('again');
  next.fail('disconnected');
  next.exit(2);
  await sent;
  expect(next.child.kill).toHaveBeenCalledOnce();
  expect(events.map(e => e.type)).toEqual(['error', 'done', 'error', 'done']);
});

it('supplies browser credentials only in the allowed invocation environment', async () => {
  const { adapter } = await setup('claude');
  const browser = { token: 'fake-token', endpoint: 'http://127.0.0.1:4321/mcp' };
  const proc = processFixture();
  const sent = adapter.send('open', { browser });
  proc.exit();
  await sent;
  expect(create.mock.calls[0][2]).toEqual({ env: { FOLYN_BROWSER_TOKEN: browser.token } });
  expect(create.mock.calls[0][1].join(' ')).not.toContain(browser.token);
  const next = processFixture();
  const again = adapter.send('continue');
  next.exit();
  await again;
  expect(create.mock.calls[1][2]).toBeUndefined();
  await expect((await setup('qoder')).adapter.send('open', { browser })).rejects.toThrow();
});

it('registers Pi settlement before writing, reuses its child, and cancels outstanding requests', async () => {
  const { adapter, events } = await setup('pi');
  const proc = processFixture();
  proc.child.write.mockImplementationOnce(async () => proc.out('{"type":"agent_settled"}\n'));
  await adapter.send('first');
  expect(adapter.isRunning()).toBe(false);
  const next = adapter.send('second');
  await expect(adapter.send('duplicate')).rejects.toThrow(/busy/);
  await adapter.stop();
  await next;
  proc.exit();
  expect(events.map(e => e.type)).toEqual(['done', 'done']);
  expect(proc.spawn).toHaveBeenCalledOnce();
  expect(proc.child.kill).toHaveBeenCalledOnce();
});

it('settles Pi handled prompts and rejected requests without waiting for a non-existent run', async () => {
  const { adapter, events } = await setup('pi');
  const proc = processFixture();
  proc.child.write.mockImplementationOnce(async () => {
    proc.out('{"type":"response","command":"prompt","success":true,"data":{"disposition":"handled"}}\n');
  });
  await adapter.send('handled');
  proc.child.write.mockImplementationOnce(async () => {
    proc.out('{"type":"response","command":"prompt","success":false,"error":"rejected"}\n');
  });
  await adapter.send('rejected');
  await adapter.stop();
  expect(events).toEqual([{ type: 'done' }, { type: 'error', content: 'rejected' }, { type: 'done' }]);
});

it('prefers the Codex turn failure detail to a generic nonzero exit code', async () => {
  const { adapter, events } = await setup('codex');
  const proc = processFixture();
  const sent = adapter.send('test');
  proc.out('{"type":"turn.failed","error":{"message":"quota reached"}}\n');
  proc.exit(1);
  await sent;
  expect(events).toEqual([{ type: 'error', content: 'quota reached' }, { type: 'done' }]);
});

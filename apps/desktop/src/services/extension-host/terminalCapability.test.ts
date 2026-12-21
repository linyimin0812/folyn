import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { __internals as eventInternals } from '@tauri-apps/api/event';
import {
  createExtensionTerminal,
  writeExtensionTerminal,
  resizeExtensionTerminal,
  pollExtensionTerminal,
  killExtensionTerminal,
  closeExtensionTerminals,
  __internals as terminalInternals,
} from './terminalCapability';

beforeEach(() => {
  terminalInternals.reset();
  eventInternals.reset();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue('/bin/zsh');
});

describe('extension terminal capability', () => {
  it('creates a PTY session with an extension-namespaced host id', async () => {
    const result = await createExtensionTerminal('demo-extension', {
      cwd: '/tmp/proj',
      cols: 100,
      rows: 30,
      theme: 'dark',
    });
    expect(result.shell).toBe('/bin/zsh');
    expect(result.id).toMatch(/^term-/);
    expect(invoke).toHaveBeenCalledWith('terminal_create', expect.objectContaining({
      cwd: '/tmp/proj',
      shell: null,
      cols: 100,
      rows: 30,
      theme: 'dark',
    }));
    const args = vi.mocked(invoke).mock.calls[0][1] as { id: string };
    expect(args.id).toBe(`ext:demo-extension:${result.id.replace(/^term-/, '')}`);
  });

  it('buffers PTY output events and drains them on poll', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'terminal_create' ? '/bin/zsh' : undefined));
    const { id } = await createExtensionTerminal('demo-extension', {});
    const hostId = (vi.mocked(invoke).mock.calls[0][1] as { id: string }).id;
    eventInternals.emitTo('terminal-output', { payload: { id: hostId, data: 'aGVsbG8=' } });
    eventInternals.emitTo('terminal-output', { payload: { id: hostId, data: 'd29ybGQ=' } });
    await expect(pollExtensionTerminal('demo-extension', id, 0)).resolves.toEqual({
      chunks: ['aGVsbG8=', 'd29ybGQ='],
      exited: false,
    });
    // Drained: a second poll with no wait is immediately empty.
    await expect(pollExtensionTerminal('demo-extension', id, 0)).resolves.toEqual({
      chunks: [],
      exited: false,
    });
  });

  it('long-polls until output arrives', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'terminal_create' ? '/bin/zsh' : undefined));
    const { id } = await createExtensionTerminal('demo-extension', {});
    const hostId = (vi.mocked(invoke).mock.calls[0][1] as { id: string }).id;
    const pending = pollExtensionTerminal('demo-extension', id, 5000);
    eventInternals.emitTo('terminal-output', { payload: { id: hostId, data: 'eA==' } });
    await expect(pending).resolves.toEqual({ chunks: ['eA=='], exited: false });
  });

  it('reports exit and wakes a pending poll', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'terminal_create' ? '/bin/zsh' : undefined));
    const { id } = await createExtensionTerminal('demo-extension', {});
    const hostId = (vi.mocked(invoke).mock.calls[0][1] as { id: string }).id;
    const pending = pollExtensionTerminal('demo-extension', id, 5000);
    eventInternals.emitTo('terminal-exit', { payload: { id: hostId } });
    await expect(pending).resolves.toEqual({ chunks: [], exited: true });
    await expect(pollExtensionTerminal('demo-extension', id, 0)).resolves.toEqual({
      chunks: [],
      exited: true,
    });
  });

  it('forwards write and resize to the host session id', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'terminal_create' ? '/bin/zsh' : undefined));
    const { id } = await createExtensionTerminal('demo-extension', {});
    const hostId = (vi.mocked(invoke).mock.calls[0][1] as { id: string }).id;
    vi.mocked(invoke).mockClear();
    await writeExtensionTerminal('demo-extension', id, 'ls\r');
    expect(invoke).toHaveBeenCalledWith('terminal_write', { id: hostId, data: 'ls\r' });
    await resizeExtensionTerminal('demo-extension', id, 120, 40);
    expect(invoke).toHaveBeenCalledWith('terminal_resize', { id: hostId, cols: 120, rows: 40 });
  });

  it('denies another extension from polling or writing a session', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'terminal_create' ? '/bin/zsh' : undefined));
    const { id } = await createExtensionTerminal('demo-extension', {});
    await expect(pollExtensionTerminal('other-extension', id, 0)).rejects.toThrow(/belongs to another extension/);
    await expect(writeExtensionTerminal('other-extension', id, 'x')).rejects.toThrow(/belongs to another extension/);
    await expect(killExtensionTerminal('other-extension', id)).rejects.toThrow(/belongs to another extension/);
  });

  it('kills a session and wakes pending polls with closed', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'terminal_create' ? '/bin/zsh' : undefined));
    const { id } = await createExtensionTerminal('demo-extension', {});
    const hostId = (vi.mocked(invoke).mock.calls[0][1] as { id: string }).id;
    const pending = pollExtensionTerminal('demo-extension', id, 5000);
    await expect(killExtensionTerminal('demo-extension', id)).resolves.toBe(true);
    await expect(pending).resolves.toEqual({ chunks: [], exited: true, closed: true });
    expect(invoke).toHaveBeenCalledWith('terminal_kill', { id: hostId });
    await expect(killExtensionTerminal('demo-extension', id)).resolves.toBe(false);
  });

  it('closeExtensionTerminals releases only that extension’s sessions', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'terminal_create' ? '/bin/zsh' : undefined));
    const { id } = await createExtensionTerminal('a-ext', {});
    await createExtensionTerminal('b-ext', {});
    closeExtensionTerminals('a-ext');
    await expect(pollExtensionTerminal('a-ext', id, 0)).resolves.toEqual({
      chunks: [],
      exited: true,
      closed: true,
    });
    expect(terminalInternals.sessionCount()).toBe(1);
  });
});

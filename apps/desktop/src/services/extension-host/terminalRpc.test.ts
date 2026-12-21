import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtensionManifest } from '@folyn/extension-host';
import { invoke } from '@tauri-apps/api/core';
import { __internals as eventInternals } from '@tauri-apps/api/event';
import { dispatchExtensionRpc, hasPermission } from './rpcBridge';
import { __internals as terminalInternals } from './terminalCapability';

function manifest(overrides: Partial<ExtensionManifest> = {}): ExtensionManifest {
  return {
    id: 'demo-extension',
    name: 'Demo',
    version: '1.0.0',
    tier: 'trusted',
    main: 'index.js',
    permissions: { terminal: true },
    ...overrides,
  };
}

const resolvePath = async (p: string) => p;

beforeEach(() => {
  terminalInternals.reset();
  eventInternals.reset();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue('/bin/zsh');
});

describe('terminal RPC permission gate', () => {
  it('exposes the terminal permission helper', () => {
    expect(hasPermission(manifest(), 'terminal')).toBe(true);
    expect(hasPermission(manifest({ permissions: {} }), 'terminal')).toBe(false);
  });

  it('denies sandbox-tier manifests', async () => {
    const m = manifest({ tier: 'sandbox', html: 'index.html' });
    await expect(dispatchExtensionRpc(m, m.id, 'terminal:create', {}, resolvePath)).rejects.toThrow(
      /trusted tier only/,
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it('denies trusted manifests without permissions.terminal', async () => {
    const m = manifest({ permissions: {} });
    await expect(dispatchExtensionRpc(m, m.id, 'terminal:create', {}, resolvePath)).rejects.toThrow(
      /terminal permission not granted/,
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it('creates and polls a terminal through the RPC surface', async () => {
    const m = manifest();
    const created = await dispatchExtensionRpc(m, m.id, 'terminal:create', {
      cols: 80,
      rows: 24,
      theme: 'light',
    }, resolvePath) as { id: string; shell: string };
    expect(created.shell).toBe('/bin/zsh');
    expect(invoke).toHaveBeenCalledWith('terminal_create', expect.objectContaining({
      cols: 80,
      rows: 24,
      theme: 'light',
    }));

    const hostId = (vi.mocked(invoke).mock.calls[0][1] as { id: string }).id;
    eventInternals.emitTo('terminal-output', { payload: { id: hostId, data: 'aGk=' } });
    await expect(
      dispatchExtensionRpc(m, m.id, 'terminal:poll', { id: created.id, waitMs: 0 }, resolvePath),
    ).resolves.toEqual({ chunks: ['aGk='], exited: false });

    await dispatchExtensionRpc(m, m.id, 'terminal:write', { id: created.id, data: 'ls\r' }, resolvePath);
    expect(invoke).toHaveBeenCalledWith('terminal_write', { id: hostId, data: 'ls\r' });

    await dispatchExtensionRpc(m, m.id, 'terminal:resize', { id: created.id, cols: 120, rows: 40 }, resolvePath);
    expect(invoke).toHaveBeenCalledWith('terminal_resize', { id: hostId, cols: 120, rows: 40 });

    await expect(
      dispatchExtensionRpc(m, m.id, 'terminal:kill', { id: created.id }, resolvePath),
    ).resolves.toEqual({ killed: true });
    expect(invoke).toHaveBeenCalledWith('terminal_kill', { id: hostId });
  });

  it('rejects malformed params before reaching Rust', async () => {
    const m = manifest();
    await expect(
      dispatchExtensionRpc(m, m.id, 'terminal:write', { id: 'x' }, resolvePath),
    ).rejects.toThrow(/data: string/);
    await expect(
      dispatchExtensionRpc(m, m.id, 'terminal:create', { theme: 'sepia' }, resolvePath),
    ).rejects.toThrow(/theme/);
    expect(invoke).not.toHaveBeenCalled();
  });
});

/**
 * The plain-TCP socket over a fake host: each command is an invoke, and the
 * test plays the Rust side by choosing what the next read returns.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtensionManifest } from '@folyn/extension-host';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {},
}));

import { connectTcp } from './netSocket';

const manifest = (hosts?: string[]): ExtensionManifest => ({
  id: 'db', name: 'DB', version: '1.0.0', tier: 'trusted', main: 'index.js',
  permissions: hosts ? { net: { hosts } } : {},
});
const b64 = (s: string) => btoa(s);
const text = (b: Uint8Array | null) => (b === null ? null : new TextDecoder().decode(b));

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'extension_net_tcp_connect') return 9;
    return null;
  });
});

describe('connectTcp', () => {
  it('refuses an undeclared host before reaching the host', async () => {
    await expect(connectTcp(manifest(['db.example.test:5432']), 'other.example.test', 5432)).rejects.toThrow(/permissions\.net\.hosts/);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('opens, reads bytes in order, and closes on the host null', async () => {
    const socket = await connectTcp(manifest(['*:*']), 'db.example.test', 5432);
    expect(invokeMock).toHaveBeenCalledWith('extension_net_tcp_connect', {
      extensionId: 'db', host: 'db.example.test', port: 5432,
    });

    invokeMock.mockResolvedValueOnce(b64('hello '));
    expect(text(await socket.read())).toBe('hello ');
    invokeMock.mockResolvedValueOnce(b64('world'));
    expect(text(await socket.read())).toBe('world');
    invokeMock.mockResolvedValueOnce(null);
    expect(await socket.read()).toBeNull();
    expect(await socket.read()).toBeNull();
  });

  it('writes text and bytes as base64 to its own id', async () => {
    const socket = await connectTcp(manifest(['*:*']), 'db.example.test', 5432);
    await socket.write('SELECT 1');
    await socket.write(Uint8Array.from([0, 255]));
    expect(invokeMock).toHaveBeenCalledWith('extension_net_tcp_write', {
      extensionId: 'db', id: 9, data: b64('SELECT 1'),
    });
    expect(invokeMock).toHaveBeenCalledWith('extension_net_tcp_write', {
      extensionId: 'db', id: 9, data: 'AP8=',
    });
  });

  it('upgrades in place with startTls and surfaces a handshake failure', async () => {
    const socket = await connectTcp(manifest(['*:*']), 'db.example.test', 5432);
    await socket.startTls();
    expect(invokeMock).toHaveBeenCalledWith('extension_net_tcp_start_tls', { extensionId: 'db', id: 9 });
    expect(socket.error).toBeNull();

    invokeMock.mockRejectedValueOnce(new Error('TLS with db.example.test failed'));
    await expect(socket.startTls()).rejects.toThrow(/TLS with db.example.test failed/);
    expect(socket.error).toBe('TLS with db.example.test failed');
  });

  it('turns a failed read into null and keeps the error', async () => {
    const socket = await connectTcp(manifest(['*:*']), 'db.example.test', 5432);
    invokeMock.mockRejectedValueOnce(new Error('net:read failed: reset'));
    expect(await socket.read()).toBeNull();
    expect(socket.error).toBe('net:read failed: reset');
    await expect(socket.write('x')).rejects.toThrow(/closed/);
  });

  it('closes once and forgets the host connection', async () => {
    const socket = await connectTcp(manifest(['*:*']), 'db.example.test', 5432);
    await socket.close();
    await socket.close();
    expect(invokeMock).toHaveBeenCalledTimes(2); // connect + one close
    expect(invokeMock).toHaveBeenLastCalledWith('extension_net_tcp_close', { extensionId: 'db', id: 9 });
    await expect(socket.read()).resolves.toBeNull();
  });
});

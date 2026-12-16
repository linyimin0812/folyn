import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtensionManifest } from '@folyn/extension-host';

// The new sandbox RPCs (vault:create-note / window:open-external) touch the
// active vault store, Tauri IPC and the opener plugin; this file isolates
// those from rpcBridge.test.ts's module-level mocks.
const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  openUrl: vi.fn(),
  vaultState: {
    isLoading: false,
    currentVault: {
      id: 'vault-a',
      basePath: '/mock/vault/',
      providerType: 'tauri',
    } as { id: string; basePath: string; providerType: string } | null,
    refreshFileTree: vi.fn(),
  },
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.openUrl }));
vi.mock('@/services/rigChat', () => ({ runRigChat: vi.fn() }));
vi.mock('@/store/vaultStore', () => ({ useVaultStore: { getState: () => mocks.vaultState } }));

import { dispatchExtensionRpc } from './rpcBridge';

function manifest(permissions: ExtensionManifest['permissions']): ExtensionManifest {
  return {
    id: 'demo-extension',
    name: 'Demo',
    version: '1.0.0',
    tier: 'sandbox',
    main: 'index.js',
    html: 'index.html',
    permissions,
  };
}

const writeManifest = manifest({ vault: { write: true } });
const windowManifest = manifest({ window: true });

const resolvePath = vi.fn(async (relativePath: string) => `/mock/data/${relativePath}`);

function rpc(
  m: ExtensionManifest,
  method: string,
  params: unknown,
): Promise<unknown> {
  return dispatchExtensionRpc(m, m.id, method, params, resolvePath);
}

/** Fake `extension_vault_io`: `exists` reports from `existing`, createText resolves. */
function mockVaultIo(existing: string[] = []): void {
  mocks.invoke.mockImplementation(async (_command: string, args?: Record<string, unknown>) => {
    if (args?.operation === 'exists') return existing.includes(args.path as string);
    return null;
  });
}

function createTextCalls(): Array<Record<string, unknown>> {
  return mocks.invoke.mock.calls
    .map(([, args]) => args as Record<string, unknown>)
    .filter((args) => args?.operation === 'createText');
}

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.openUrl.mockReset();
  resolvePath.mockClear();
  mocks.vaultState.isLoading = false;
  mocks.vaultState.currentVault = {
    id: 'vault-a',
    basePath: '/mock/vault/',
    providerType: 'tauri',
  };
  mocks.vaultState.refreshFileTree = vi.fn();
});

describe('vault:create-note', () => {
  it('creates the note in the pinned active vault and refreshes the file tree', async () => {
    mockVaultIo();
    const result = await rpc(writeManifest, 'vault:create-note', {
      path: 'notes/demo.md',
      content: '# Demo',
    });

    expect(result).toEqual({ path: 'notes/demo.md' });
    expect(mocks.invoke).toHaveBeenNthCalledWith(1, 'extension_vault_io', {
      extensionId: 'demo-extension',
      root: '/mock/vault',
      path: 'notes/demo.md',
      operation: 'exists',
      content: null,
    });
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, 'extension_vault_io', {
      extensionId: 'demo-extension',
      root: '/mock/vault',
      path: 'notes/demo.md',
      operation: 'createText',
      content: '# Demo',
    });
    expect(mocks.vaultState.refreshFileTree).toHaveBeenCalledTimes(1);
  });

  it('adds a numeric suffix when the suggested name already exists', async () => {
    mockVaultIo(['notes/demo.md']);
    const result = await rpc(writeManifest, 'vault:create-note', {
      path: 'notes/demo.md',
      content: 'second',
    });

    expect(result).toEqual({ path: 'notes/demo 2.md' });
    expect(createTextCalls().map((args) => args.path)).toEqual(['notes/demo 2.md']);
    expect(mocks.vaultState.refreshFileTree).toHaveBeenCalledTimes(1);
  });

  it('retries the next suffix when createText loses a race', async () => {
    const created = new Set<string>();
    let raced = false;
    mocks.invoke.mockImplementation(async (_command: string, args?: Record<string, unknown>) => {
      const operation = args?.operation as string;
      const path = args?.path as string;
      if (operation === 'exists') return created.has(path) || (raced && path === 'notes/demo.md');
      if (path === 'notes/demo.md' && !raced) {
        raced = true;
        throw new Error('already exists');
      }
      created.add(path);
      return null;
    });

    const result = await rpc(writeManifest, 'vault:create-note', {
      path: 'notes/demo.md',
      content: 'second',
    });

    expect(result).toEqual({ path: 'notes/demo 2.md' });
    expect(created.has('notes/demo 2.md')).toBe(true);
    expect(mocks.vaultState.refreshFileTree).toHaveBeenCalledTimes(1);
  });

  it('propagates a non-collision create error', async () => {
    mocks.invoke.mockImplementation(async (_command: string, args?: Record<string, unknown>) => {
      if (args?.operation === 'exists') return false;
      throw new Error('symlink rejected');
    });

    await expect(
      rpc(writeManifest, 'vault:create-note', { path: 'demo.md', content: 'x' }),
    ).rejects.toThrow('symlink rejected');
    expect(mocks.vaultState.refreshFileTree).not.toHaveBeenCalled();
  });

  it('gives up after the maximum number of collision attempts', async () => {
    mocks.invoke.mockImplementation(async () => true);

    await expect(
      rpc(writeManifest, 'vault:create-note', { path: 'demo.md', content: 'x' }),
    ).rejects.toThrow(/could not find an available file name/);
    expect(createTextCalls()).toHaveLength(0);
    expect(mocks.invoke).toHaveBeenCalledTimes(1000);
  });

  it('keeps writing to the captured root after a vault switch and skips the stale refresh', async () => {
    mocks.invoke.mockImplementation(async (_command: string, args?: Record<string, unknown>) => {
      if (args?.operation === 'createText') {
        mocks.vaultState.currentVault = {
          id: 'vault-b',
          basePath: '/mock/vault-b/',
          providerType: 'tauri',
        };
        return null;
      }
      return false;
    });

    const result = await rpc(writeManifest, 'vault:create-note', {
      path: 'demo.md',
      content: 'pinned',
    });

    expect(result).toEqual({ path: 'demo.md' });
    expect(mocks.invoke).toHaveBeenCalledWith('extension_vault_io', {
      extensionId: 'demo-extension',
      root: '/mock/vault',
      path: 'demo.md',
      operation: 'createText',
      content: 'pinned',
    });
    expect(mocks.vaultState.refreshFileTree).not.toHaveBeenCalled();
  });

  it('denies when vault.write is not granted', async () => {
    mockVaultIo();
    await expect(
      rpc(manifest({ vault: { insertContent: true } }), 'vault:create-note', {
        path: 'demo.md',
        content: 'x',
      }),
    ).rejects.toThrow(/vault\.write not granted/);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('denies when vault.write is explicitly false', async () => {
    mockVaultIo();
    await expect(
      rpc(manifest({ vault: { write: false } }), 'vault:create-note', {
        path: 'demo.md',
        content: 'x',
      }),
    ).rejects.toThrow(/vault\.write not granted/);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('requires string path and content params', async () => {
    await expect(rpc(writeManifest, 'vault:create-note', { path: 'demo.md' })).rejects.toThrow(
      /\{ path, content \}/,
    );
    await expect(
      rpc(writeManifest, 'vault:create-note', { path: 42, content: 'x' }),
    ).rejects.toThrow(/\{ path, content \}/);
    await expect(
      rpc(writeManifest, 'vault:create-note', { path: 'demo.md', content: 42 }),
    ).rejects.toThrow(/\{ path, content \}/);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it.each([
    '../escape.md',
    '/absolute.md',
    'notes\\demo.md',
    'C:demo.md',
    'notes//demo.md',
    'notes/./demo.md',
    'notes/demo.txt',
    'notes/',
  ])('rejects invalid path %s without touching the filesystem', async (path) => {
    mockVaultIo();
    await expect(
      rpc(writeManifest, 'vault:create-note', { path, content: 'x' }),
    ).rejects.toThrow();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('rejects while the vault is loading, with no vault, or with an unsupported provider', async () => {
    mockVaultIo();

    mocks.vaultState.isLoading = true;
    await expect(
      rpc(writeManifest, 'vault:create-note', { path: 'demo.md', content: 'x' }),
    ).rejects.toThrow(/still loading/);

    mocks.vaultState.isLoading = false;
    mocks.vaultState.currentVault = null;
    await expect(
      rpc(writeManifest, 'vault:create-note', { path: 'demo.md', content: 'x' }),
    ).rejects.toThrow(/no active vault/);

    mocks.vaultState.currentVault = {
      id: 'vault-a',
      basePath: '/mock/vault/',
      providerType: 's3',
    };
    await expect(
      rpc(writeManifest, 'vault:create-note', { path: 'demo.md', content: 'x' }),
    ).rejects.toThrow(/provider is not supported/);

    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('writes to a github-provider vault too', async () => {
    mockVaultIo();
    mocks.vaultState.currentVault = {
      id: 'vault-gh',
      basePath: '/mock/gh/',
      providerType: 'github',
    };
    const result = await rpc(writeManifest, 'vault:create-note', {
      path: 'demo.md',
      content: 'x',
    });
    expect(result).toEqual({ path: 'demo.md' });
    expect(mocks.invoke).toHaveBeenCalledWith('extension_vault_io', expect.objectContaining({
      root: '/mock/gh',
    }));
  });
});

describe('window:open-external', () => {
  it('opens http(s) URLs with the system opener', async () => {
    mocks.openUrl.mockResolvedValue(undefined);
    const result = await rpc(windowManifest, 'window:open-external', {
      url: 'https://example.com/docs?q=1',
    });
    expect(result).toEqual({ ok: true });
    expect(mocks.openUrl).toHaveBeenCalledWith('https://example.com/docs?q=1');
  });

  it('denies when the window permission is not granted', async () => {
    await expect(
      rpc(manifest({ clipboard: true }), 'window:open-external', {
        url: 'https://example.com',
      }),
    ).rejects.toThrow(/window permission not granted/);
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'data:text/html,<script>alert(1)</script>',
  ])('rejects non-http(s) URL %s', async (url) => {
    await expect(rpc(windowManifest, 'window:open-external', { url })).rejects.toThrow(
      /Only HTTP\(S\) URLs are supported/,
    );
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it('rejects URLs with credentials', async () => {
    await expect(
      rpc(windowManifest, 'window:open-external', {
        url: 'https://user:pass@example.com/docs',
      }),
    ).rejects.toThrow(/Only HTTP\(S\) URLs are supported/);
    await expect(
      rpc(windowManifest, 'window:open-external', {
        url: 'https://user@example.com/docs',
      }),
    ).rejects.toThrow(/Only HTTP\(S\) URLs are supported/);
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it('requires a string url', async () => {
    await expect(rpc(windowManifest, 'window:open-external', {})).rejects.toThrow(
      /requires \{ url \}/,
    );
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it('rejects malformed URLs', async () => {
    await expect(
      rpc(windowManifest, 'window:open-external', { url: 'not a url' }),
    ).rejects.toThrow();
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });
});

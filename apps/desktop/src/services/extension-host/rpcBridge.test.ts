import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RpcBridge, isPathInScope, isOriginAllowed, hasPermission, dispatchExtensionRpc } from './rpcBridge';
import type { ExtensionManifest, ExtensionAiStreamEvent } from '@folyn/extension-host';
import { __internals as fsInternals } from '@tauri-apps/plugin-fs';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { invoke } from '@tauri-apps/api/core';

// ── AI capability mocks ─────────────────────────────────────────────────────
const { runRigChatMock, aiConfigGetMock, storageGetMock, storageSetMock } = vi.hoisted(() => {
  return {
    runRigChatMock: vi.fn(),
    aiConfigGetMock: vi.fn(),
    storageGetMock: vi.fn(),
    storageSetMock: vi.fn(),
  };
});
vi.mock('@/services/rigChat', () => ({ runRigChat: runRigChatMock }));
vi.mock('@/utils/storageClient', () => ({
  storageClient: { get: storageGetMock, set: storageSetMock },
}));
vi.mock('@/store/aiConfigStore', () => ({
  useAiConfigStore: { getState: aiConfigGetMock },
  resolvePairConfig: (pair: { provider: string; model: string } | null, state = aiConfigGetMock()) => {
    if (!pair) return null;
    const slot = state.providerSettings?.[pair.provider];
    if (!slot || !slot.apiKey) return null;
    return {
      provider: pair.provider,
      model: pair.model,
      apiKey: slot.apiKey,
      baseUrl: slot.baseUrl ?? '',
      thinkingBudget: null,
    };
  },
}));
vi.mock('@/services/providers/catalog', () => ({
  allProviders: (customerProviders: Record<string, unknown> = {}) => [
    { id: 'anthropic' },
    { id: 'openai' },
    ...Object.keys(customerProviders).map((id) => ({ id })),
  ],
  providerAvatarChar: () => 'A',
  providerDisplayName: (e: { id: string }) => `Label:${e.id}`,
}));
vi.mock('@/services/providers/icon', () => ({ providerIconUrl: () => undefined }));

// ── Fixtures ─────────────────────────────────────────────────────────────────

function sandboxManifest(overrides: Partial<ExtensionManifest> = {}): ExtensionManifest {
  return {
    id: 'demo-extension',
    name: 'Demo',
    version: '1.0.0',
    tier: 'sandbox',
    main: 'index.js',
    html: 'index.html',
    permissions: {
      fs: { scope: ['data/**'] },
      http: { origins: ['https://api.example.com'] },
      clipboard: true,
      dialog: true,
      window: true,
      vault: { readActive: true, insertContent: true },
    },
    ...overrides,
  };
}

/** Trusted-tier fixture for the process:exec cases: `permissions.exec.programs`
 * declares `curl` (the shape the curl tool extension ships). */
function trustedManifest(overrides: Partial<ExtensionManifest> = {}): ExtensionManifest {
  return {
    id: 'demo-extension',
    name: 'Demo',
    version: '1.0.0',
    tier: 'trusted',
    main: 'index.js',
    permissions: {
      exec: { programs: ['curl'] },
    },
    ...overrides,
  };
}

/** A fake target window that captures postMessage calls. */
function fakeTarget() {
  const sent: unknown[] = [];
  const target = {
    postMessage: vi.fn((msg: unknown, _origin: string) => {
      sent.push(msg);
    }),
  };
  return { target: target as unknown as Window, sent };
}

beforeEach(() => {
  fsInternals.reset();
  runRigChatMock.mockReset();
  aiConfigGetMock.mockReset();
  storageGetMock.mockReset();
  storageSetMock.mockReset();
  aiConfigGetMock.mockReturnValue({
    extensionPair: { provider: 'anthropic', model: 'sonnet' },
    providerSettings: {
      anthropic: { apiKey: 'sk-test', baseUrl: '', enabled: true, selectedModelIds: ['sonnet', 'opus'] },
    },
    customerProviders: {},
  });
});

// ── Pure helper tests ────────────────────────────────────────────────────────

describe('isPathInScope', () => {
  it('matches data/** for nested files', () => {
    expect(isPathInScope('data/foo.txt', ['data/**'])).toBe(true);
    expect(isPathInScope('data/sub/bar.json', ['data/**'])).toBe(true);
    expect(isPathInScope('data/sub/deep/x.txt', ['data/**'])).toBe(true);
  });

  it('matches data/ itself (base dir of data/**)', () => {
    // data/** should match "data" as the zero-segment case
    expect(isPathInScope('data', ['data/**'])).toBe(true);
  });

  it('rejects path outside scope', () => {
    expect(isPathInScope('config/settings.json', ['data/**'])).toBe(false);
    expect(isPathInScope('index.html', ['data/**'])).toBe(false);
  });

  it('rejects path traversal', () => {
    expect(isPathInScope('../escape', ['data/**'])).toBe(false);
    expect(isPathInScope('data/../escape', ['data/**'])).toBe(false);
  });

  it('skips vault: tokens in scope', () => {
    expect(isPathInScope('data/x.txt', ['vault:read-active', 'data/**'])).toBe(true);
    expect(isPathInScope('vault:read-active', ['vault:read-active', 'data/**'])).toBe(false);
  });

  it('matches single-segment glob (*)', () => {
    expect(isPathInScope('config/settings.json', ['config/*'])).toBe(true);
    expect(isPathInScope('config/sub/deep.json', ['config/*'])).toBe(false);
  });

  it('rejects empty path', () => {
    expect(isPathInScope('', ['data/**'])).toBe(false);
  });

  it('rejects when scope is empty', () => {
    expect(isPathInScope('data/foo.txt', [])).toBe(false);
  });
});

describe('isOriginAllowed', () => {
  it('matches exact origin', () => {
    expect(isOriginAllowed('https://api.example.com/data', ['https://api.example.com'])).toBe(true);
  });

  it('rejects different origin', () => {
    expect(isOriginAllowed('https://evil.com/data', ['https://api.example.com'])).toBe(false);
  });

  it('rejects when allowlist is empty', () => {
    expect(isOriginAllowed('https://api.example.com/data', [])).toBe(false);
  });

  it('rejects invalid URL', () => {
    expect(isOriginAllowed('not-a-url', ['https://api.example.com'])).toBe(false);
  });

  it('handles port-specific origins', () => {
    expect(isOriginAllowed('http://localhost:3000/api', ['http://localhost:3000'])).toBe(true);
    expect(isOriginAllowed('http://localhost:8080/api', ['http://localhost:3000'])).toBe(false);
  });
});

describe('hasPermission', () => {
  it('returns true for granted boolean permissions', () => {
    expect(hasPermission(sandboxManifest(), 'clipboard')).toBe(true);
    expect(hasPermission(sandboxManifest(), 'dialog')).toBe(true);
    expect(hasPermission(sandboxManifest(), 'window')).toBe(true);
  });

  it('returns false for ungranted permissions', () => {
    expect(hasPermission(sandboxManifest({ permissions: { clipboard: false } }), 'clipboard')).toBe(false);
  });

  it('returns true for granted vault sub-permissions', () => {
    expect(hasPermission(sandboxManifest(), 'vault:read-active')).toBe(true);
    expect(hasPermission(sandboxManifest(), 'vault:insert-content')).toBe(true);
  });

  it('requires vault.write === true for vault:write', () => {
    expect(hasPermission(sandboxManifest({ permissions: { vault: { write: true } } }), 'vault:write')).toBe(true);
    expect(hasPermission(sandboxManifest(), 'vault:write')).toBe(false);
    expect(hasPermission(sandboxManifest({ permissions: { vault: { write: false } } }), 'vault:write')).toBe(false);
  });

  it('returns false when no permissions object', () => {
    const m = sandboxManifest();
    delete m.permissions;
    expect(hasPermission(m, 'clipboard')).toBe(false);
  });

  it('returns false for unknown capability', () => {
    expect(hasPermission(sandboxManifest(), 'unknown:cap')).toBe(false);
  });
});

// ── RpcBridge message protocol round-trip ────────────────────────────────────

describe('RpcBridge / message protocol', () => {
  it('sends lifecycle messages to iframe', () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    bridge.sendLifecycle('activate');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ type: 'lifecycle', event: 'activate' });

    bridge.sendLifecycle('deactivate');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ type: 'lifecycle', event: 'deactivate' });

    bridge.dispose();
  });

  it('sends invoke and resolves on invoke-result', async () => {
    const manifest = sandboxManifest();
    const { target } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    // Capture the invoke message
    const targetObj = target as unknown as { postMessage: (msg: unknown) => void };
    let invokeId = '';
    const origPost = targetObj.postMessage;
    targetObj.postMessage = vi.fn((msg: unknown) => {
      const m = msg as { type: string; id: string; command: string };
      if (m.type === 'invoke') invokeId = m.id;
    });

    const promise = bridge.invokeCommand('my-command', { x: 1 });

    // Simulate the iframe sending back an invoke-result
    await Promise.resolve();
    bridge.handleMessage(
      { type: 'invoke-result', id: invokeId, result: 'ok' },
      target,
    );

    await expect(promise).resolves.toBe('ok');
    bridge.dispose();
    targetObj.postMessage = origPost;
  });

  it('rejects invoke on timeout if iframe never responds', async () => {
    vi.useFakeTimers();
    const manifest = sandboxManifest();
    const { target } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    const promise = bridge.invokeCommand('no-response');
    vi.advanceTimersByTime(31_000);
    await expect(promise).rejects.toThrow(/timed out/);
    bridge.dispose();
    vi.useRealTimers();
  });

  it('ignores messages from wrong source', () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    // Message from a different window — should be ignored
    bridge.handleMessage(
      { type: 'request', id: '1', method: 'clipboard:read', params: {} },
      {} as Window,
    );
    expect(sent).toHaveLength(0);
    bridge.dispose();
  });

  it('dispose rejects pending invokes and stops listening', async () => {
    const manifest = sandboxManifest();
    const { target } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    const promise = bridge.invokeCommand('pending');
    bridge.dispose();
    await expect(promise).rejects.toThrow(/bridge disposed/);
  });
});

// ── RpcBridge capability gating ──────────────────────────────────────────────

describe('RpcBridge / fs scope enforcement', () => {
  it('reads a file within scope', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    // Pre-seed the fs mock with a file at the resolved path
    await fsInternals.root.children.clear() || true;
    // The bridge resolves via homeDir mock → /mock/home/.folyn/extensions/demo-extension/data/test.txt
    // We can't easily seed without a real path, so use a custom resolver
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
      resolveExtensionPath: async (p) => `/mock/extensions/${p}`,
    });

    // Seed the mock fs
    const { writeTextFile } = await import('@tauri-apps/plugin-fs');
    await writeTextFile('/mock/extensions/data/test.txt', 'hello');

    await bridge.handleMessage(
      { type: 'request', id: 'r1', method: 'fs:read', params: { path: 'data/test.txt' } },
      target,
    );
    await Promise.resolve();

    // Should have sent a response with result
    expect(sent).toHaveLength(1);
    const resp = sent[0] as { type: string; id: string; result?: string; error?: string };
    expect(resp.type).toBe('response');
    expect(resp.id).toBe('r1');
    expect(resp.result).toBe('hello');
    expect(resp.error).toBeUndefined();

    bridge.dispose();
  });

  it('rejects read outside scope', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
      resolveExtensionPath: async (p) => `/mock/extensions/${p}`,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'r2', method: 'fs:read', params: { path: 'secrets/key.txt' } },
      target,
    );
    await Promise.resolve();

    expect(sent).toHaveLength(1);
    const resp = sent[0] as { type: string; id: string; error?: string };
    expect(resp.error).toMatch(/out of scope/);

    bridge.dispose();
  });

  it('rejects write outside scope', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
      resolveExtensionPath: async (p) => `/mock/extensions/${p}`,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'r3', method: 'fs:write', params: { path: '../escape.txt', content: 'x' } },
      target,
    );
    await Promise.resolve();

    const resp = sent[0] as { error?: string };
    expect(resp.error).toMatch(/out of scope/);

    bridge.dispose();
  });
});

describe('RpcBridge / http origin enforcement', () => {
  it('routes allowed-origin fetch to the Rust extension_http_fetch command', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    // The Rust command returns the buffered {status, headers, body} shape.
    invoke.mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'text/plain' },
      body: 'body-text',
    });

    await bridge.handleMessage(
      { type: 'request', id: 'h1', method: 'http:fetch', params: { url: 'https://api.example.com/data' } },
      target,
    );
    await Promise.resolve();

    // Must invoke the Rust command with the extension id + url, NOT global fetch.
    expect(invoke).toHaveBeenCalledWith('extension_http_fetch', expect.objectContaining({
      extensionId: 'demo-extension',
      url: 'https://api.example.com/data',
    }));

    const resp = sent[0] as { result?: { status: number; body: string; headers: Record<string, string> } };
    expect(resp.result?.status).toBe(200);
    expect(resp.result?.body).toBe('body-text');
    expect(resp.result?.headers).toEqual({ 'content-type': 'text/plain' });

    bridge.dispose();
  });

  it('passes method/headers/body through to extension_http_fetch', async () => {
    const manifest = sandboxManifest();
    const { target } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    invoke.mockResolvedValueOnce({ status: 201, headers: {}, body: '' });

    await bridge.handleMessage(
      {
        type: 'request', id: 'h1b', method: 'http:fetch',
        params: {
          url: 'https://api.example.com/data',
          init: {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"a":1}',
          },
        },
      },
      target,
    );
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith('extension_http_fetch', expect.objectContaining({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    }));

    bridge.dispose();
  });

  it('normalizes a Headers object into a plain string map for IPC', async () => {
    const manifest = sandboxManifest();
    const { target } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    invoke.mockResolvedValueOnce({ status: 200, headers: {}, body: '' });

    const headers = new Headers();
    headers.set('x-custom', 'yes');

    await bridge.handleMessage(
      {
        type: 'request', id: 'h1c', method: 'http:fetch',
        params: { url: 'https://api.example.com/data', init: { headers } },
      },
      target,
    );
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith('extension_http_fetch', expect.objectContaining({
      headers: { 'x-custom': 'yes' },
    }));

    bridge.dispose();
  });

  it('rejects fetch from unallowed origin WITHOUT calling invoke', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'h2', method: 'http:fetch', params: { url: 'https://evil.com/data' } },
      target,
    );
    await Promise.resolve();

    // JS-side fast-fail: the Rust command must never be invoked.
    expect(invoke).not.toHaveBeenCalled();

    const resp = sent[0] as { error?: string };
    expect(resp.error).toMatch(/not allowed/);

    bridge.dispose();
  });
});

describe('RpcBridge / clipboard gating', () => {
  it('reads clipboard when permission granted', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    readText.mockResolvedValue('clipboard-content');

    await bridge.handleMessage(
      { type: 'request', id: 'c1', method: 'clipboard:read', params: {} },
      target,
    );
    await Promise.resolve();

    const resp = sent[0] as { result?: string };
    expect(resp.result).toBe('clipboard-content');

    bridge.dispose();
  });

  it('rejects clipboard read without permission', async () => {
    const manifest = sandboxManifest({ permissions: { clipboard: false } });
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'c2', method: 'clipboard:read', params: {} },
      target,
    );
    await Promise.resolve();

    const resp = sent[0] as { error?: string };
    expect(resp.error).toMatch(/clipboard permission/);

    bridge.dispose();
  });

  it('writes clipboard when permission granted', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'c3', method: 'clipboard:write', params: { text: 'hello' } },
      target,
    );
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledWith('hello');
    const resp = sent[0] as { result?: unknown };
    expect(resp.result).toBeUndefined();

    bridge.dispose();
  });
});

// ── ai:chat (sandbox streaming) ─────────────────────────────────────────────

describe('dispatchExtensionRpc / ai:chat', () => {
  it('rejects when permissions.ai.chat not declared', async () => {
    const manifest = sandboxManifest({ permissions: {} });
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'ai:chat', { sessionId: 's', prompt: 'p' }, async (p) => p, () => {}),
    ).rejects.toThrow(/permissions\.ai\.chat/);
    expect(runRigChatMock).not.toHaveBeenCalled();
  });

  it('forwards history-free background chat without changing provider/model', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    await dispatchExtensionRpc(manifest, 'demo', 'ai:chat', {
      sessionId: 'article-fragment', prompt: 'translate', persistHistory: false,
    }, async (p) => p, () => {});
    expect(runRigChatMock).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'article-fragment', historyMode: 'none', provider: 'anthropic', model: 'sonnet', apiKey: 'sk-test',
    }));
  });

  it('returns { jobId } and streams deltas via ai:chat-poll (tool-window fetch path)', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    runRigChatMock.mockImplementation(async (p: { onEvent: (e: { type: string; content?: string }) => void }) => {
      p.onEvent({ type: 'text', content: 'hello' });
      p.onEvent({ type: 'text', content: ' world' });
      p.onEvent({ type: 'done' });
    });
    const result = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat',
      { sessionId: 's', prompt: 'p' },
      async (p) => p,
    );
    const jobId = (result as { jobId?: string }).jobId;
    expect(typeof jobId).toBe('string');
    // Let the fire-and-forget chat promise settle before polling.
    await new Promise((r) => setTimeout(r, 0));
    const poll = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat-poll', { jobId }, async (p) => p,
    );
    expect(poll).toEqual({ done: true, text: 'hello world', thinking: '' });
    // The job was deleted after the done poll — a repeat poll reports done.
    const repeat = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat-poll', { jobId }, async (p) => p,
    );
    expect(repeat).toEqual({ done: true });
  });

  it('ai:chat-poll rejects without permissions and on bad params', async () => {
    const denied = sandboxManifest({ permissions: {} });
    await expect(
      dispatchExtensionRpc(denied, 'demo', 'ai:chat-poll', { jobId: 'j' }, async (p) => p),
    ).rejects.toThrow(/permissions\.ai\.chat/);
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'ai:chat-poll', {}, async (p) => p),
    ).rejects.toThrow(/ai:chat-poll requires/);
  });

  it('storage:get/set share the ext:<id>: namespace with trusted api.storage', async () => {
    const manifest = sandboxManifest();
    storageGetMock.mockResolvedValue({ hello: 1 });
    const v = await dispatchExtensionRpc(
      manifest, manifest.id, 'storage:get', { key: 'ai-assistant:messages' }, async (p) => p,
    );
    expect(v).toEqual({ hello: 1 });
    expect(storageGetMock).toHaveBeenCalledWith('ext:demo-extension:ai-assistant:messages');

    await dispatchExtensionRpc(
      manifest, manifest.id, 'storage:set', { key: 'pair', value: { provider: 'openai' } }, async (p) => p,
    );
    expect(storageSetMock).toHaveBeenCalledWith('ext:demo-extension:pair', { provider: 'openai' });
  });

  it('storage RPC validates params and treats a missing value as null', async () => {
    const manifest = sandboxManifest();
    await expect(
      dispatchExtensionRpc(manifest, manifest.id, 'storage:get', {}, async (p) => p),
    ).rejects.toThrow(/storage:get requires/);
    await dispatchExtensionRpc(
      manifest, manifest.id, 'storage:set', { key: 'k' }, async (p) => p,
    );
    expect(storageSetMock).toHaveBeenCalledWith('ext:demo-extension:k', null);
  });

  it.each([
    { failure: new Error('boom'), message: 'boom' },
    { failure: { category: 'io', detail: 'connection reset' }, message: 'connection reset' },
    { failure: { metadata: 'private' }, message: 'AI request failed without error details' },
  ])('ai:chat-poll surfaces the job error $message', async ({ failure, message }) => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    runRigChatMock.mockRejectedValue(failure);
    const result = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat',
      { sessionId: 's', prompt: 'p' },
      async (p) => p,
    );
    const jobId = (result as { jobId?: string }).jobId;
    await new Promise((r) => setTimeout(r, 0));
    const poll = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat-poll', { jobId }, async (p) => p,
    );
    expect(poll).toEqual({ done: true, error: message, text: '', thinking: '' });
  });

  it('preserves the streamed provider error when the chat also rejects', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    runRigChatMock.mockImplementation(async (p: { onEvent: (e: { type: string; content: string }) => void }) => {
      p.onEvent({ type: 'error', content: 'HTTP 503: service unavailable' });
      throw { category: 'internal', detail: 'chat failed' };
    });
    const job = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat', { sessionId: 's', prompt: 'p' }, async (p) => p,
    );
    await new Promise((r) => setTimeout(r, 0));
    const poll = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat-poll', job, async (p) => p,
    );
    expect(poll).toMatchObject({ done: true, error: 'HTTP 503: service unavailable' });
  });

  it('rejects when no pair is configured', async () => {
    aiConfigGetMock.mockReturnValue({ extensionPair: null, providerSettings: {}, customerProviders: {} });
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'ai:chat', { sessionId: 's', prompt: 'p' }, async (p) => p, () => {}),
    ).rejects.toThrow(/pick a \(provider, model\) pair/);
  });

  it('rejects an explicit pair that is not configured', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    await expect(
      dispatchExtensionRpc(
        manifest, 'demo', 'ai:chat',
        { sessionId: 's', prompt: 'p', provider: 'openai', model: 'gpt-x' },
        async (p) => p, () => {},
      ),
    ).rejects.toThrow(/pair \(openai, gpt-x\) is not configured/);
    expect(runRigChatMock).not.toHaveBeenCalled();
  });

  it('passes an explicit provider/model override to runRigChat', async () => {
    const state = aiConfigGetMock();
    aiConfigGetMock.mockReturnValue({
      ...state,
      providerSettings: {
        ...state.providerSettings,
        openai: { apiKey: 'sk-oai', baseUrl: 'https://api.openai.com/v1', enabled: true, selectedModelIds: ['gpt-x'] },
      },
    });
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat',
      { sessionId: 's', prompt: 'p', provider: 'openai', model: 'gpt-x' },
      async (p) => p, () => {},
    );
    const params = runRigChatMock.mock.calls[0][0] as { provider: string; model: string; apiKey: string };
    expect(params.provider).toBe('openai');
    expect(params.model).toBe('gpt-x');
    expect(params.apiKey).toBe('sk-oai');
  });

  it('pushes ai-stream events then resolves; filters tool/file_change', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    runRigChatMock.mockImplementation(async (p: { onEvent: (e: { type: string; content?: string; toolName?: string }) => void }) => {
      p.onEvent({ type: 'thinking', content: 'hmm' });
      p.onEvent({ type: 'text', content: 'hello' });
      p.onEvent({ type: 'tool_start', toolName: 'Read' });
      p.onEvent({ type: 'text', content: ' world' });
      p.onEvent({ type: 'file_change' });
      p.onEvent({ type: 'done' });
    });
    const events: ExtensionAiStreamEvent[] = [];
    const stream = (e: ExtensionAiStreamEvent) => events.push(e);
    await dispatchExtensionRpc(
      manifest, 'demo', 'ai:chat',
      { sessionId: 's', prompt: 'p' },
      async (p) => p, stream,
    );
    expect(events.map((e) => `${e.type}:${e.content ?? ''}`)).toEqual([
      'thinking:hmm',
      'text:hello',
      'text: world',
      'done:',
    ]);
  });
});

describe('RpcBridge / ai:chat streaming end-to-end', () => {
  it('sends ai-stream messages then final response', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
      resolveExtensionPath: async (p) => `/mock/${p}`,
    });
    runRigChatMock.mockImplementation(async (p: { onEvent: (e: { type: string; content?: string }) => void }) => {
      p.onEvent({ type: 'text', content: 'hi' });
      p.onEvent({ type: 'done' });
    });

    await bridge.handleMessage(
      { type: 'request', id: 'a1', method: 'ai:chat', params: { sessionId: 's', prompt: 'p' } },
      target,
    );
    await Promise.resolve();

    expect(sent.map((m) => (m as { type: string }).type)).toEqual(['ai-stream', 'ai-stream', 'response']);
    expect((sent[0] as { event: ExtensionAiStreamEvent }).event).toEqual({ type: 'text', content: 'hi' });
    expect((sent[1] as { event: ExtensionAiStreamEvent }).event).toEqual({ type: 'done' });
    const finalResp = sent[2] as { id: string; result?: unknown; error?: string };
    expect(finalResp.id).toBe('a1');
    expect(finalResp.error).toBeUndefined();

    bridge.dispose();
  });

  it('sends final response with error when runRigChat rejects', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
      resolveExtensionPath: async (p) => `/mock/${p}`,
    });
    runRigChatMock.mockRejectedValue(new Error('boom'));

    await bridge.handleMessage(
      { type: 'request', id: 'a2', method: 'ai:chat', params: { sessionId: 's', prompt: 'p' } },
      target,
    );
    await Promise.resolve();

    const resp = sent[sent.length - 1] as { id: string; error?: string };
    expect(resp.id).toBe('a2');
    expect(resp.error).toBe('boom');

    bridge.dispose();
  });

  it('rejects when permissions.ai.chat not declared (via bridge)', async () => {
    const manifest = sandboxManifest({ permissions: {} });
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'a3', method: 'ai:chat', params: { sessionId: 's', prompt: 'p' } },
      target,
    );
    await Promise.resolve();

    const resp = sent[0] as { id: string; error?: string };
    expect(resp.id).toBe('a3');
    expect(resp.error).toMatch(/permissions\.ai\.chat/);
    expect(runRigChatMock).not.toHaveBeenCalled();

    bridge.dispose();
  });
});

describe('dispatchExtensionRpc / ai:pairs', () => {
  it('lists enabled providers × selected models', async () => {
    const state = aiConfigGetMock();
    aiConfigGetMock.mockReturnValue({
      ...state,
      customerProviders: { custom: {} },
      providerSettings: {
        ...state.providerSettings,
        openai: { apiKey: 'sk-oai', baseUrl: '', enabled: true, selectedModelIds: ['gpt-a', 'gpt-b'] },
        custom: { apiKey: 'sk-c', baseUrl: '', enabled: true, selectedModelIds: ['c-1'] },
      },
    });
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    const result = await dispatchExtensionRpc(manifest, 'demo', 'ai:pairs', {}, async (p) => p);
    expect(result).toEqual([
      { provider: 'anthropic', model: 'sonnet', label: 'Label:anthropic' },
      { provider: 'anthropic', model: 'opus', label: 'Label:anthropic' },
      { provider: 'openai', model: 'gpt-a', label: 'Label:openai' },
      { provider: 'openai', model: 'gpt-b', label: 'Label:openai' },
      { provider: 'custom', model: 'c-1', label: 'Label:custom' },
    ]);
  });

  it('renders the shared selector with escaped labels and matching pair indices', async () => {
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    aiConfigGetMock().providerSettings.anthropic.selectedModelIds = ['sonnet', '<img onerror="x">'];
    const result = await dispatchExtensionRpc(
      manifest, 'demo', 'ai:pairs', { includeSelector: true }, async (p) => p,
    ) as { pairs: { model: string }[]; panel: string };
    expect(result.pairs[1].model).toBe('<img onerror="x">');
    expect(result.panel).toContain('role="listbox"');
    expect(result.panel).toContain('data-index="1"');
    expect(result.panel).toContain('&lt;img');
    expect(result.panel).not.toContain('<img');
    expect(JSON.stringify(result)).not.toContain('sk-test');
  });

  it('skips disabled providers and providers without selected models', async () => {
    const state = aiConfigGetMock();
    aiConfigGetMock.mockReturnValue({
      ...state,
      providerSettings: {
        anthropic: { apiKey: 'sk-test', baseUrl: '', enabled: false, selectedModelIds: ['sonnet'] },
        openai: { apiKey: 'sk-oai', baseUrl: '', enabled: true, selectedModelIds: [] },
      },
    });
    const manifest = sandboxManifest({ permissions: { ai: { chat: true } } });
    const result = await dispatchExtensionRpc(manifest, 'demo', 'ai:pairs', {}, async (p) => p);
    expect(result).toEqual([]);
  });

  it('rejects without permissions.ai.chat', async () => {
    const manifest = sandboxManifest({ permissions: {} });
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'ai:pairs', {}, async (p) => p),
    ).rejects.toThrow(/ai:pairs denied/);
  });
});

// ── process:exec / process:exec-poll (trusted-tier job+poll) ─────────────────

describe('dispatchExtensionRpc / process:exec', () => {
  it('returns { jobId } then delivers stdout/stderr/exitCode via process:exec-poll', async () => {
    const manifest = trustedManifest();
    invoke.mockResolvedValueOnce({ stdout: 'body\n', stderr: '', exitCode: 0 });
    const result = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec',
      { program: 'curl', args: ['https://httpbin.org/get'] },
      async (p) => p,
    );
    const jobId = (result as { jobId?: string }).jobId;
    expect(typeof jobId).toBe('string');
    // The exec is fire-and-forget — settle the mock's promise chain before polling.
    await new Promise((r) => setTimeout(r, 0));
    expect(invoke).toHaveBeenCalledWith('extension_exec', {
      extensionId: 'demo',
      program: 'curl',
      args: ['https://httpbin.org/get'],
      cwd: null,
      execId: jobId,
    });
    const poll = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId }, async (p) => p,
    );
    expect(poll).toEqual({ done: true, stdout: 'body\n', stderr: '', exitCode: 0 });
    // The done poll deletes the job — a repeat poll just reports done.
    const repeat = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId }, async (p) => p,
    );
    expect(repeat).toEqual({ done: true });
  });

  it('sandbox-tier manifest is denied without reaching invoke', async () => {
    const manifest = sandboxManifest();
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec', { program: 'curl', args: [] }, async (p) => p),
    ).rejects.toThrow(/trusted tier only/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('trusted manifest with the program undeclared is denied', async () => {
    const manifest = trustedManifest({ permissions: { exec: { programs: ['git'] } } });
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec', { program: 'curl', args: [] }, async (p) => p),
    ).rejects.toThrow(/program not declared: curl/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('surfaces an exec failure (curl missing) as { done, error } on poll', async () => {
    const manifest = trustedManifest();
    invoke.mockRejectedValueOnce(new Error('process:exec failed to run curl: No such file or directory'));
    const result = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec', { program: 'curl', args: [] }, async (p) => p,
    );
    const jobId = (result as { jobId?: string }).jobId;
    await new Promise((r) => setTimeout(r, 0));
    const poll = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId }, async (p) => p,
    );
    expect(poll).toEqual({
      done: true,
      error: 'process:exec failed to run curl: No such file or directory',
    });
  });

  it('process:exec-poll rejects on bad params and wrong tier', async () => {
    const manifest = trustedManifest();
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec-poll', {}, async (p) => p),
    ).rejects.toThrow(/process:exec-poll requires/);
    const sandbox = sandboxManifest();
    await expect(
      dispatchExtensionRpc(sandbox, 'demo', 'process:exec-poll', { jobId: 'j' }, async (p) => p),
    ).rejects.toThrow(/trusted tier only/);
  });

  it('process:exec-poll reports done for an unknown jobId (idempotent)', async () => {
    const manifest = trustedManifest();
    const poll = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId: 'no-such-job' }, async (p) => p,
    );
    expect(poll).toEqual({ done: true });
  });

  it('validates process:exec params', async () => {
    const manifest = trustedManifest();
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec', {}, async (p) => p),
    ).rejects.toThrow(/process:exec requires/);
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec', { program: 'curl', args: ['-v', 42] }, async (p) => p),
    ).rejects.toThrow(/args must be string\[\]/);
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec', { program: 'curl', cwd: 123 }, async (p) => p),
    ).rejects.toThrow(/cwd must be a string/);
  });

  it('process:exec-poll denied when exec.programs is not granted', async () => {
    const manifest = trustedManifest({ permissions: {} });
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec-poll', { jobId: 'j' }, async (p) => p),
    ).rejects.toThrow(/permissions.exec.programs not granted/);
  });

  it('evicts the oldest done jobs once the map exceeds the 64 cap', async () => {
    const manifest = trustedManifest();
    // Deferred completions: create 65 pending jobs, complete them all, then
    // the 66th insert triggers evictDoneExecJobs() with 65 done entries.
    const resolvers: Array<(v: { stdout: string; stderr: string; exitCode: number }) => void> = [];
    invoke.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));
    const jobIds: string[] = [];
    for (let k = 0; k < 65; k++) {
      const r = await dispatchExtensionRpc(
        manifest, 'demo', 'process:exec', { program: 'curl', args: [] }, async (p) => p,
      );
      jobIds.push((r as { jobId?: string }).jobId!);
    }
    resolvers.forEach((res) => res({ stdout: 'x', stderr: '', exitCode: 0 }));
    await new Promise((r) => setTimeout(r, 0)); // settle .then/.finally chains
    resolvers.length = 0;
    // Insert #66 → map size 66 > 64 → the two oldest done jobs are evicted.
    const r66 = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec', { program: 'curl', args: [] }, async (p) => p,
    );
    const jobId66 = (r66 as { jobId?: string }).jobId!;
    await new Promise((r) => setTimeout(r, 0));
    expect(invoke).toHaveBeenCalledTimes(66);
    // Evicted (jobs 1, 2) → unknown jobId → bare { done: true }.
    await expect(dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId: jobIds[0] }, async (p) => p,
    )).resolves.toEqual({ done: true });
    await expect(dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId: jobIds[1] }, async (p) => p,
    )).resolves.toEqual({ done: true });
    // Kept (job 3) → still delivers its result.
    await expect(dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId: jobIds[2] }, async (p) => p,
    )).resolves.toEqual({ done: true, stdout: 'x', stderr: '', exitCode: 0 });
    // Job 66 is still pending (its resolver was never called).
    await expect(dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId: jobId66 }, async (p) => p,
    )).resolves.toEqual({ done: false });
  });
});

// ── process:exec-cancel (trusted-tier kill; Rust extension_exec_kill) ────────

describe('dispatchExtensionRpc / process:exec-cancel', () => {
  /** Start a pending exec (never resolving) and return its jobId — the
   *  kill path only needs a live job entry, not a real child. */
  async function startPendingExec(extensionId: string): Promise<string> {
    invoke.mockImplementation(() => new Promise(() => {}));
    const r = await dispatchExtensionRpc(
      trustedManifest(), extensionId, 'process:exec',
      { program: 'curl', args: [] },
      async (p) => p,
    );
    return (r as { jobId?: string }).jobId!;
  }

  it('trusted + declared cancels via extension_exec_kill with the jobId as exec id', async () => {
    const manifest = trustedManifest();
    invoke.mockImplementation(() => new Promise(() => {}));
    const r = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec',
      { program: 'curl', args: [] },
      async (p) => p,
    );
    const jobId = (r as { jobId?: string }).jobId!;
    invoke.mockReset(); // drop the pending exec's call record for a clean assert
    invoke.mockResolvedValueOnce(true);
    const out = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-cancel', { jobId }, async (p) => p,
    );
    expect(out).toEqual({ cancelled: true });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('extension_exec_kill', {
      extensionId: 'demo',
      execId: jobId,
    });
  });

  it('sandbox-tier manifest is denied without reaching invoke', async () => {
    const sandbox = sandboxManifest();
    await expect(
      dispatchExtensionRpc(sandbox, 'demo', 'process:exec-cancel', { jobId: 'j' }, async (p) => p),
    ).rejects.toThrow(/trusted tier only/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('trusted manifest without exec.programs is denied', async () => {
    const manifest = trustedManifest({ permissions: {} });
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec-cancel', { jobId: 'j' }, async (p) => p),
    ).rejects.toThrow(/permissions.exec.programs not granted/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('kill returning false reports cancelled: false', async () => {
    const manifest = trustedManifest();
    invoke.mockImplementation(() => new Promise(() => {}));
    const r = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec',
      { program: 'curl', args: [] },
      async (p) => p,
    );
    const jobId = (r as { jobId?: string }).jobId!;
    invoke.mockReset();
    invoke.mockResolvedValueOnce(false); // already finished / unknown exec id
    const out = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-cancel', { jobId }, async (p) => p,
    );
    expect(out).toEqual({ cancelled: false });
  });

  it('rejects bad params', async () => {
    const manifest = trustedManifest();
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec-cancel', {}, async (p) => p),
    ).rejects.toThrow(/process:exec-cancel requires/);
    await expect(
      dispatchExtensionRpc(manifest, 'demo', 'process:exec-cancel', { jobId: 42 }, async (p) => p),
    ).rejects.toThrow(/process:exec-cancel requires/);
  });

  it('reports cancelled: false for an unknown jobId without invoking kill', async () => {
    const manifest = trustedManifest();
    const out = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-cancel', { jobId: 'no-such-job' }, async (p) => p,
    );
    expect(out).toEqual({ cancelled: false });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('only the extension that started the job can cancel it', async () => {
    const jobId = await startPendingExec('ext-a');
    await expect(
      dispatchExtensionRpc(trustedManifest(), 'ext-b', 'process:exec-cancel', { jobId }, async (p) => p),
    ).rejects.toThrow(/was not started by/);
    // ext-b never reaches the Rust kill command.
    expect(invoke).toHaveBeenCalledTimes(1); // only the process:exec call
    expect(invoke).not.toHaveBeenCalledWith('extension_exec_kill', expect.anything());
  });
});

describe('dispatchExtensionRpc / process:exec killed-run delivery', () => {
  it('delivers a cancelled run as exitCode null + killed true on poll', async () => {
    const manifest = trustedManifest();
    // What extension_exec returns for a killed child (Rust: exit_code null,
    // killed Some(true); serde omits nothing here but null stays null).
    invoke.mockResolvedValueOnce({ stdout: 'partial\n', stderr: '', exitCode: null, killed: true });
    const r = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec',
      { program: 'curl', args: [] },
      async (p) => p,
    );
    const jobId = (r as { jobId?: string }).jobId!;
    await new Promise((r2) => setTimeout(r2, 0)); // settle the exec invoke chain
    const poll = await dispatchExtensionRpc(
      manifest, 'demo', 'process:exec-poll', { jobId }, async (p) => p,
    );
    expect(poll).toEqual({
      done: true,
      stdout: 'partial\n',
      stderr: '',
      exitCode: null,
      killed: true,
    });
  });
});

describe('dispatchExtensionRpc / env:get', () => {
  it('returns current {theme, locale} from host stores', async () => {
    const manifest = sandboxManifest();
    // No permission flag for env:get — env is non-sensitive.
    const result = await dispatchExtensionRpc(
      manifest,
      'demo',
      'env:get',
      undefined,
      async (p) => `/mock/${p}`,
    );
    expect(result).toMatchObject({
      theme: expect.stringMatching(/^(light|dark)$/),
      locale: expect.any(String),
    });
  });
});

describe('RpcBridge / env-event push', () => {
  it('pushes env-event for theme change after stores subscribe', async () => {
    const manifest = sandboxManifest();
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    // Wait for the bridge's dynamic-import env subscription setup to resolve
    // (both stores). The bridge's Promise.all needs two imports to land.
    await Promise.all([
      import('@/store/appearanceStore'),
      import('@/store/localeStore'),
    ]);
    await new Promise((r) => setTimeout(r, 0));

    const { useAppearanceStore } = await import('@/store/appearanceStore');
    const before = useAppearanceStore.getState().theme;
    const next = before === 'dark' ? 'light' : 'dark';
    useAppearanceStore.getState().setTheme(next);

    // Allow the store subscriber + postMessage to flush.
    await new Promise((r) => setTimeout(r, 0));

    const envEvents = sent.filter(
      (m): m is { type: 'env-event'; event: 'theme' | 'locale'; value: string } =>
        typeof m === 'object' && m !== null && (m as { type?: string }).type === 'env-event',
    );
    expect(envEvents.length).toBeGreaterThanOrEqual(1);
    expect(envEvents[envEvents.length - 1].event).toBe('theme');
    expect(envEvents[envEvents.length - 1].value).toMatch(/^(light|dark)$/);

    bridge.dispose();
  });
});

// ── vault:read-binary (sandbox File Viewer capability, doc §29) ─────────────

describe('RpcBridge / vault:read-binary gating', () => {
  // Hoisted store mocks — the bridge imports these lazily inside the handler.
  const { editorGetMock, vaultGetMock } = vi.hoisted(() => ({
    editorGetMock: vi.fn(),
    vaultGetMock: vi.fn(),
  }));
  vi.mock('@/store/editorStore', () => ({ useEditorStore: { getState: editorGetMock } }));
  vi.mock('@/store/vaultStore', () => ({ useVaultStore: { getState: vaultGetMock } }));

  beforeEach(() => {
    editorGetMock.mockReset();
    vaultGetMock.mockReset();
    fsInternals.reset();
  });

  it('returns the active document bytes when vault.readBinary is granted', async () => {
    const manifest = sandboxManifest({
      permissions: { vault: { readBinary: true } },
    });
    editorGetMock.mockReturnValue({
      tabs: [{ id: 't1', path: 'docs/report.docx' }], activeTabId: 't1',
    });
    vaultGetMock.mockReturnValue({ currentVault: { basePath: '/mock/vault' } });

    // Seed the mock fs with bytes at the resolved vault path.
    const { writeFile } = await import('@tauri-apps/plugin-fs');
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await writeFile('/mock/vault/docs/report.docx', bytes);

    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'rb1', method: 'vault:read-binary', params: {} },
      target,
    );
    await Promise.resolve();

    expect(sent).toHaveLength(1);
    const resp = sent[0] as { type: string; id: string; result?: Uint8Array; error?: string };
    expect(resp.type).toBe('response');
    expect(resp.id).toBe('rb1');
    expect(resp.error).toBeUndefined();
    expect(resp.result instanceof Uint8Array).toBe(true);
    expect(Array.from(resp.result as Uint8Array)).toEqual([1, 2, 3, 4]);

    bridge.dispose();
  });

  it('denies when vault.readBinary is not granted', async () => {
    const manifest = sandboxManifest(); // no readBinary
    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'rb2', method: 'vault:read-binary', params: {} },
      target,
    );
    await Promise.resolve();

    const resp = sent[0] as { type: string; error?: string };
    expect(resp.error).toMatch(/readBinary not granted/);
    bridge.dispose();
  });

  it('throws when no active document path', async () => {
    const manifest = sandboxManifest({
      permissions: { vault: { readBinary: true } },
    });
    editorGetMock.mockReturnValue({ tabs: [], activeTabId: null });
    vaultGetMock.mockReturnValue({ currentVault: { basePath: '/mock/vault' } });

    const { target, sent } = fakeTarget();
    const bridge = new RpcBridge({
      extensionId: manifest.id,
      manifest,
      targetWindow: () => target,
    });

    await bridge.handleMessage(
      { type: 'request', id: 'rb3', method: 'vault:read-binary', params: {} },
      target,
    );
    await Promise.resolve();

    const resp = sent[0] as { type: string; error?: string };
    expect(resp.error).toMatch(/no active document path/);
    bridge.dispose();
  });
});

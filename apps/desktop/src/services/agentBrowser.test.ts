import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '@/store/editorStore';
import { useVaultStore } from '@/store/vaultStore';
import { useAiStore } from '@/store/aiStore';
import { useBrowserTurn } from '@/store/browserTurnStore';
import { startBrowserTurn, supportsAgentBrowser } from './agentBrowser';

const { invoke, confirm } = vi.hoisted(() => ({ invoke: vi.fn(), confirm: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke, convertFileSrc: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm }));

const url = 'https://example.com/';
let sid: string;
let request: (url: string | null) => void;

beforeEach(() => {
  confirm.mockReset().mockResolvedValue(true);
  invoke.mockReset().mockImplementation(async (cmd, args) => {
    if (cmd === 'start_browser_turn') {
      request = args.onOpen.onmessage;
      return 'http://127.0.0.1:4567/mcp';
    }
  });
  useVaultStore.setState({ activeVaultId: null });
  useEditorStore.setState({ tabs: [], activeTabId: null });
  sid = useAiStore.getState().createSession();
  useAiStore.getState().setSessionStreaming(sid, true);
});

afterEach(() => {
  useBrowserTurn.setState({ turn: null });
  useAiStore.setState({ sessions: [], activeSessionId: null });
  useEditorStore.setState({ tabs: [], activeTabId: null });
});

describe('one-turn browser access', () => {
  it('only offers a grant for supported Agent adapters', () => {
    expect(supportsAgentBrowser('agent', 'codex')).toBe(true);
    expect(supportsAgentBrowser('agent', 'claude')).toBe(true);
    expect(supportsAgentBrowser('ask', 'claude')).toBe(false);
    expect(supportsAgentBrowser('chat', 'codex')).toBe(false);
    expect(supportsAgentBrowser('agent', 'pi')).toBe(false);
  });

  it('opens a distinct tab and cannot reopen it after takeover', async () => {
    useEditorStore.getState().openWebTab(url);
    const { stop, browser } = await startBrowserTurn(sid, null);
    const label = useBrowserTurn.getState().turn?.label;
    expect(label).toMatch(/^wv-agent-/);
    expect(browser.token).not.toEqual(label);
    request(url);
    await vi.waitFor(() => expect(useEditorStore.getState().activeTabId).toBe(label));
    expect(useEditorStore.getState().tabs).toHaveLength(2);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('https://example.com'), expect.anything());
    await stop();
    request(url);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('stop_browser_turn', { label });
    expect(useBrowserTurn.getState().turn).toBeNull();
    expect(useEditorStore.getState().activeTabId).toBe(label);
    expect(useAiStore.getState().getSession(sid)?.isStreaming).toBe(true);
  });

  it('discards delayed approval after stopping and isolates the next grant', async () => {
    let resolve!: (approved: boolean) => void;
    confirm.mockReturnValueOnce(new Promise<boolean>(r => { resolve = r; }));
    const first = await startBrowserTurn(sid, null);
    const oldRequest = request;
    request(url);
    await first.stop();
    const second = await startBrowserTurn(sid, null);
    resolve(true);
    oldRequest(null);
    await first.stop();
    expect(second.browser.token).not.toBe(first.browser.token);
    expect(useBrowserTurn.getState().turn).not.toBeNull();
    expect(useEditorStore.getState().tabs).toHaveLength(0);
    await second.stop();
  });

  it.each(['deny', 'finish', 'switch', 'vault', 'close'])('revokes on %s', async (reason) => {
    await startBrowserTurn(sid, null);
    const label = useBrowserTurn.getState().turn!.label;
    if (reason === 'deny') {
      confirm.mockResolvedValueOnce(false);
      request(url);
    } else if (reason === 'finish') useAiStore.getState().setSessionStreaming(sid, false);
    else if (reason === 'switch') useAiStore.getState().createSession();
    else if (reason === 'vault') useVaultStore.setState({ activeVaultId: 'another' });
    else {
      request(url);
      await vi.waitFor(() => expect(useEditorStore.getState().activeTabId).toBe(label));
      useEditorStore.getState().closeTab(label);
    }
    await vi.waitFor(() => expect(useBrowserTurn.getState().turn).toBeNull());
    expect(invoke).toHaveBeenCalledWith('stop_browser_turn', { label });
    expect(useEditorStore.getState().tabs).toHaveLength(0);
  });
});

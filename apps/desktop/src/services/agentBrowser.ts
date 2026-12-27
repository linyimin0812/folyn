import { ADAPTERS, isAdapterId } from '@folyn/cli-adapter';
import { Channel } from '@tauri-apps/api/core';
import { confirm } from '@tauri-apps/plugin-dialog';
import i18n from '@/i18n';
import { useAiStore } from '@/store/aiStore';
import { useEditorStore } from '@/store/editorStore';
import { useVaultStore } from '@/store/vaultStore';
import { useNavStore } from '@/store/navStore';
import { endBrowserTurn, useBrowserTurn } from '@/store/browserTurnStore';
import { commitActiveEditorEdit } from './editorHandleRegistry';
import { invoke } from './tauriInvoke';

export function supportsAgentBrowser(mode: string, adapter: string) {
  return mode === 'agent' && isAdapterId(adapter) && ADAPTERS[adapter].browser;
}

function current(label: string) {
  const { turn } = useBrowserTurn.getState();
  return turn?.label === label && !turn.stopping;
}

async function openPage(label: string, url: string) {
  if (!current(label)) return;
  const page = new URL(url);
  const approved = await confirm(i18n.t('browser:approveSite', { site: page.origin }), {
    title: i18n.t('browser:agentTab'), kind: 'warning',
  });
  if (!current(label)) return;
  if (!approved || !(await commitActiveEditorEdit(useEditorStore.getState().activeTabId))) {
    await endBrowserTurn(label);
    return;
  }
  if (!current(label)) return;
  const editor = useEditorStore.getState();
  editor.addTab({
    id: label, path: url, fileType: 'web', activity: 'files', content: '', isDirty: false,
    name: `${i18n.t('browser:agentTab')} · ${page.host}`,
  });
  useEditorStore.setState({ activePanel: 'files' });
  useNavStore.getState().setCurrentPage('editor');
}

export async function startBrowserTurn(sessionId: string, vaultId: string | null) {
  const label = `wv-agent-${crypto.randomUUID()}`;
  const token = crypto.randomUUID();
  const validSession = () => useVaultStore.getState().activeVaultId === vaultId
    && useAiStore.getState().activeSessionId === sessionId
    && useAiStore.getState().getSession(sessionId)?.isStreaming;
  if (!validSession() || useBrowserTurn.getState().turn) throw new Error(i18n.t('browser:startFailed'));

  useBrowserTurn.setState({ turn: { label, sessionId, stopping: false } });
  const stop = () => endBrowserTurn(label);
  const check = () => { if (!validSession()) void stop(); };
  const unsubscribe = [
    useAiStore.subscribe(check),
    useVaultStore.subscribe(check),
    useEditorStore.subscribe((state, previous) => {
      if (previous.activeTabId === label &&
          (state.activeTabId !== label || !state.tabs.some(tab => tab.id === label))) void stop();
    }),
    useNavStore.subscribe((state, previous) => {
      if (previous.currentPage === 'editor' && state.currentPage !== 'editor') void stop();
    }),
    useBrowserTurn.subscribe(({ turn }) => {
      if (turn?.label === label) return;
      for (const dispose of unsubscribe) dispose();
      window.removeEventListener('pagehide', stop);
    }),
  ];
  window.addEventListener('pagehide', stop);
  try {
    const onOpen = new Channel<string | null>();
    onOpen.onmessage = (url) => {
      if (url === null) {
        if (useBrowserTurn.getState().turn?.label === label) useBrowserTurn.setState({ turn: null });
        return;
      }
      void openPage(label, url).catch(stop);
    };
    const endpoint = await invoke<string>('start_browser_turn', { label, token, onOpen });
    if (!current(label) || !validSession()) {
      // Stop can race native registration while the start IPC is pending.
      await invoke('stop_browser_turn', { label });
      throw new Error('Cancelled');
    }
    return { browser: { endpoint, token }, stop };
  } catch {
    await stop();
    throw new Error(i18n.t('browser:startFailed'));
  }
}

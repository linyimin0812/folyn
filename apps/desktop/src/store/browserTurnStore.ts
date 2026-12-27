import { create } from 'zustand';
import i18n from '@/i18n';
import { invoke } from '@/services/tauriInvoke';
import { useToastStore } from './toastStore';

interface BrowserTurn {
  label: string;
  sessionId: string;
  stopping: boolean;
}

// The active AI session alone can own a live grant. Neither the token nor
// page contents belong in a persisted chat, tab list or settings store.
export const useBrowserTurn = create<{ turn: BrowserTurn | null }>(() => ({ turn: null }));

export async function endBrowserTurn(label: string) {
  const { turn } = useBrowserTurn.getState();
  if (!turn || turn.label !== label || turn.stopping) return;
  useBrowserTurn.setState({ turn: { ...turn, stopping: true } });
  try {
    await invoke('stop_browser_turn', { label });
    if (useBrowserTurn.getState().turn?.label === label) useBrowserTurn.setState({ turn: null });
  } catch {
    if (useBrowserTurn.getState().turn?.label !== label) return;
    useBrowserTurn.setState({ turn });
    useToastStore.getState().push(i18n.t('browser:stopFailed'));
  }
}

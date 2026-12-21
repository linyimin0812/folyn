import { create } from 'zustand';

const dismissedKey = 'folyn:chrome-import-dismissed';

function initiallyVisible(): boolean {
  try {
    return window.localStorage?.getItem(dismissedKey) !== '1';
  } catch {
    return true;
  }
}

interface ChromeImportState {
  visible: boolean;
  busy: boolean;
  error: string | null;
  show: () => void;
  dismiss: () => void;
  begin: () => void;
  fail: (error: string) => void;
}

// All tabs share the native cookie store. Only dismissal survives a restart.
export const useChromeImportStore = create<ChromeImportState>((set) => ({
  visible: initiallyVisible(),
  busy: false,
  error: null,
  show: () => set({ visible: true }),
  dismiss: () => {
    set({ visible: false, busy: false, error: null });
    try {
      window.localStorage?.setItem(dismissedKey, '1');
    } catch {
      // Dismissal still applies for this session when storage is unavailable.
    }
  },
  begin: () => set({ busy: true, error: null }),
  fail: (error) => set({ busy: false, error }),
}));

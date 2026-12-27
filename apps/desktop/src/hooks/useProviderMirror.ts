import { useEffect } from 'react';
import {
  installProviderMirror,
  requestProviderSnapshot,
} from '@/services/extension-host/providerSnapshot';

/**
 * Mirror the main window's provider config into this realm's store instances.
 *
 * Mount this in EVERY secondary Tauri window that reads provider config. The
 * `extension-tool-panel` shell owns it for all of its branches (builtin tool
 * hosts, third-party iframes, and full-page extension popups) — the same way
 * it owns `useTheme` and the settings sync, because the page branch mounts no
 * builtin host. Without it the 数据库 page's AI panel reports 「尚未配置可用模型」
 * while the main window's providers work: provider config lives in
 * `~/.folyn/providers/`, is loaded only by the main window, and belongs to no
 * persisted settings slice, so `hydrateAllStores` cannot restore it here.
 *
 * The registration/snapshot logic lives in
 * `services/extension-host/providerSnapshot` so the host `ai.pairs()`
 * capability can share it (and wait for the snapshot) without a second
 * listener.
 */
export function useProviderMirror() {
  useEffect(() => {
    void installProviderMirror();
    // The main window's startup broadcast fired before this popup mounted, and
    // if the config is already stable no store change pushes it again — ask
    // for the current snapshot explicitly.
    void requestProviderSnapshot();
  }, []);
}

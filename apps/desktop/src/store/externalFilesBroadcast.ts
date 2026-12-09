/**
 * Broadcast the external-file state (pinned external folders + MRU external
 * files) to secondary Tauri windows (pet-panel), so the panel's search can
 * surface external files by name without touching the disk itself.
 *
 * Mirrors `startFileTreeBroadcast` (vaultStore) / `startProvidersBroadcast`
 * (aiConfigStore): the MAIN window owns the authoritative stores (folder
 * trees are built there via fs; the MRU registers on open) and pushes them
 * to secondary windows on change, debounced ~300ms. The pet-panel listens
 * on `pet://external-files-updated` and `setState`s into its own store
 * instances; a panel that mounts AFTER the initial emit requests a snapshot
 * via `pet://external-files-request`.
 *
 * Caller is responsible for only invoking this in the MAIN window
 * (MainWindowChrome) — a secondary window starting it would re-broadcast its
 * mirrored state back to itself.
 */

import { useExternalFolderStore, type ExternalFolder } from './externalFolderStore';
import { useExternalFileStore, type ExternalFile } from './externalFileStore';

/** Payload shape of `pet://external-files-updated`. Plain serializable
 *  objects — the folder trees already cross the wire this way for the vault
 *  tree. */
export interface ExternalFilesSnapshot {
  folders: ExternalFolder[];
  files: ExternalFile[];
}

export function startExternalFilesBroadcast(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const emit = async () => {
    if (stopped) return;
    try {
      const { emit } = await import('@tauri-apps/api/event');
      const { folders } = useExternalFolderStore.getState();
      const { files } = useExternalFileStore.getState();
      await emit('pet://external-files-updated', { folders, files });
    } catch {
      // Non-tauri (tests) or emit failed — non-fatal.
    }
  };
  const debounce = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void emit();
    }, 300);
  };
  // Push initial state so a freshly-opened pet panel sees the current
  // external state without waiting for the next store change.
  void emit();
  let prevFolders = useExternalFolderStore.getState().folders;
  const unsubFolders = useExternalFolderStore.subscribe((state) => {
    if (state.folders !== prevFolders) {
      prevFolders = state.folders;
      debounce();
    }
  });
  let prevFiles = useExternalFileStore.getState().files;
  const unsubFiles = useExternalFileStore.subscribe((state) => {
    if (state.files !== prevFiles) {
      prevFiles = state.files;
      debounce();
    }
  });
  // ponytail: request-response. A secondary window that mounts AFTER the
  // initial emit misses it; if the external state is already loaded and
  // stable, no store change fires to push it again. Listen for
  // `pet://external-files-request` from secondary windows and re-emit the
  // current snapshot. Mirrors the `pet://file-tree-request` pattern in
  // startFileTreeBroadcast. The listener is main-window-only because
  // startExternalFilesBroadcast is only called from MainWindowChrome.
  let reqUnlisten: (() => void) | undefined;
  (async () => {
    if (stopped) return;
    try {
      const { listen } = await import('@tauri-apps/api/event');
      reqUnlisten = await listen('pet://external-files-request', () => {
        void emit();
      });
    } catch {
      // Non-tauri (tests) or listen failed — non-fatal.
    }
  })();
  return () => {
    stopped = true;
    unsubFolders();
    unsubFiles();
    reqUnlisten?.();
    if (timer) clearTimeout(timer);
  };
}

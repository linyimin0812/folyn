/**
 * External-file store — the MRU list of externally opened FILES in the Files
 * panel's External section. Mirrors `externalFolderStore` (folders are their
 * own rows in the same section) but holds plain paths, not trees: a row's
 * whole job is re-opening/activating the existing `ext:` tab via
 * `openFile`, which already owns reading, writing, and persistence of the
 * tab itself.
 *
 * Lifecycle: entries persist until MANUALLY removed (the × button) — the
 * user chose "remember until removed" over "follow the open tabs" (PRD
 * 11-28-open-external-path follow-up v3). Removing a row never closes the
 * tab.
 *
 * Registration point: `editorIoService.openExternalPaths`'s file branch —
 * the single router every external channel (typed path, picker, drag-drop,
 * Open-With) funnels through. Files opened by clicking inside a registered
 * external folder's tree are NOT registered (they are already reachable in
 * that tree; the ExternalSection filters such rows out anyway).
 *
 * MRU: re-adding an existing path moves it to the front; new entries are
 * prepended. No disk existence check on add (the caller just opened the
 * file via stat).
 *
 * Persisted: absolute path array, via storageClient key `externalFiles`.
 * On init each path is re-verified (exists on disk); missing files are
 * dropped and the persisted list trimmed, so stale entries never accumulate.
 */

import { create } from 'zustand';
import { storageClient } from '@/utils/storageClient';
import { isExternalPath } from '@/utils/isExternalPath';
import { leafName } from '@/utils/leafName';
import { isTauri } from '@/utils/platform';

const STORAGE_KEY = 'externalFiles';

export interface ExternalFile {
  /** Absolute path of the file. */
  path: string;
  /** File display name (last path segment, separator-agnostic). */
  name: string;
}

interface ExternalFileState {
  files: ExternalFile[];
  /** Restore persisted files (startup; no-op outside Tauri). */
  init: () => Promise<void>;
  /** Register a file by known-opened path: dedupe + MRU move-to-front /
   *  prepend, then persist. No disk check (the caller just stat'ed it). */
  addFile: (path: string) => void;
  /** Drop a file from the list + persist (never touches any open tab). */
  removeFile: (path: string) => void;
}

async function persistPaths(paths: string[]): Promise<void> {
  try {
    await storageClient.set(STORAGE_KEY, paths);
  } catch (err) {
    console.warn('[externalFileStore] persist failed:', err);
  }
}

async function existsOnDisk(absPath: string): Promise<boolean> {
  const { exists } = await import('@tauri-apps/plugin-fs');
  return exists(absPath);
}

export const useExternalFileStore = create<ExternalFileState>((set, get) => ({
  files: [],

  init: async () => {
    if (!isTauri()) return;
    try {
      const paths = (await storageClient.get<string[]>(STORAGE_KEY)) ?? [];
      const absPaths = (Array.isArray(paths) ? paths : []).filter(
        (p) => typeof p === 'string' && isExternalPath(p),
      );
      // Note: sequential, not Promise.all — existsOnDisk dynamically
      // imports @tauri-apps/plugin-fs, and concurrent dynamic imports under
      // vitest's vi.mock can return an unmocked module instance (false
      // negatives); awaited sequentially each call resolves the mock
      // correctly (same trap documented in externalFolderStore.init).
      const kept: string[] = [];
      for (const p of absPaths) {
        if (await existsOnDisk(p)) kept.push(p);
      }
      set({ files: kept.map((p) => ({ path: p, name: leafName(p) })) });
      // Trim persisted list to the files that actually resolved.
      if (kept.length !== absPaths.length) {
        await persistPaths(kept);
      }
    } catch (err) {
      console.warn('[externalFileStore] init failed:', err);
      set({ files: [] });
    }
  },

  addFile: (path) => {
    const files = get().files;
    // MRU: existing entry moves to the front; new entries prepend.
    const rest = files.filter((f) => f.path !== path);
    const next = [{ path, name: leafName(path) }, ...rest];
    set({ files: next });
    void persistPaths(next.map((f) => f.path));
  },

  removeFile: (path) => {
    const next = get().files.filter((f) => f.path !== path);
    set({ files: next });
    void persistPaths(next.map((f) => f.path));
  },
}));

/** Test seam: reset the store state (storageClient's own cache is reset via
 *  its mock / __resetForTesting). */
export function __clearExternalFileCache(): void {
  useExternalFileStore.setState({ files: [] });
}

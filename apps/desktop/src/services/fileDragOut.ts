/**
 * Drag sidebar files out to the OS (desktop, Finder, WeChat, Mail, …).
 *
 * The sidebar runs its own mouse-drag until the pointer leaves the window;
 * at that point the paths are resolved to real absolute filesystem paths and
 * the Rust `drag_out_files` command starts a native drag session. Paths from
 * the vault tree are vault-relative, while external-section paths are
 * already OS paths — resolve both before crossing the IPC boundary.
 */

import { invoke } from '@tauri-apps/api/core';
import { join } from '@tauri-apps/api/path';
import { isTauri } from '@/utils/platform';
import { resolveBasePath } from '@/utils/pathResolver';
import { resolveAbsolutePath } from '@/services/externalFileProvider';
import { useVaultStore } from '@/store/vaultStore';

export type DragOutOrigin = 'vault' | 'external';

/** Resolve sidebar paths (vault-relative for vault rows, already OS-level
 *  for external rows) into absolute paths the OS drag session can carry.
 *  Non-local vaults have no on-disk files to drag, so they resolve to []. */
export async function resolveDragOutPaths(
  paths: string[],
  origin: DragOutOrigin,
): Promise<string[]> {
  if (paths.length === 0) return [];

  if (origin === 'external') {
    return Promise.all(paths.map((path) => resolveAbsolutePath(path)));
  }

  const vault = useVaultStore.getState().currentVault;
  if (!vault || (vault.providerType !== 'tauri' && vault.providerType !== 'github')) {
    return [];
  }
  const base = await resolveBasePath(vault.basePath);
  return Promise.all(paths.map((path) => join(base, path)));
}

/** Resolve and start a native OS drag of the given sidebar entries. */
export async function startFileDragOut(
  paths: string[],
  origin: DragOutOrigin,
): Promise<void> {
  if (!isTauri()) return;
  const absolutePaths = await resolveDragOutPaths(paths, origin);
  if (absolutePaths.length === 0) return;
  await invoke('drag_out_files', { paths: absolutePaths });
}

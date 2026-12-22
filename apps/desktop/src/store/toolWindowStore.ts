/**
 * Tool-window state.
 *
 * Tracks the last window returned by each extension tool command. The
 * shared popup serves one tool at a time. Detached tools have their own
 * native windows and Rust also closes them on disable or uninstall, even
 * when they were detached without another command invocation.
 *
 * State management conventions (see .trellis/spec/desktop/frontend/state-
 * management.md): granular selectors, `getState()` for imperative code
 * (Tauri event listeners in App.tsx), no whole-store subscriptions.
 */

import { create } from 'zustand';
import { isTauri } from '@/utils/platform';
import { useExtensionPageStore } from '@/store/extensionPageStore';
import { usePetStore } from '@/store/petStore';
import { extensionDisplayName } from '@/store/extensionStore';
import type { ToolContribution } from '@folyn/extension-host';

export interface OpenToolWindow {
  label: string;
  extensionId: string;
  toolId: string;
  title: string;
}

interface ToolWindowState {
  windows: OpenToolWindow[];
  /** Open (or focus) the tool window. Singleton per tool: if the window is
   * already open Rust returns its existing label, which we dedup against
   * the tracked list so `.windows` never holds duplicates. */
  open: (extensionId: string, tool: ToolContribution) => Promise<void>;
  /** Close a specific window by label. No-op if not open. */
  close: (label: string) => Promise<void>;
  /** Close all windows for a extension (used on deactivate). */
  closeAllForExtension: (extensionId: string) => Promise<void>;
  /** Remove a window from tracking (called after the OS window closes). */
  remove: (label: string) => void;
}

export const useToolWindowStore = create<ToolWindowState>((set, get) => ({
  windows: [],

  open: async (extensionId, tool) => {
    if (!isTauri()) return;
    // Rust resolves the destination and handles native fullscreen teardown.
    const { invoke } = await import('@tauri-apps/api/core');
    const title = tool.title ?? `${extensionId}/${tool.id}`;
    let label: string;
    try {
      label = await invoke<string>('open_extension_tool_window', {
        extensionId,
        mainPageId: useExtensionPageStore.getState().pages.find(
          (page) => page.id.startsWith(`ext:${extensionId}.`),
        )?.id,
        toolId: tool.id,
        entry: tool.entry,
        title,
        extensionName: extensionDisplayName(extensionId, title),
      });
    } catch (err) {
      console.error(`[extension-host] open_extension_tool_window failed for ${extensionId}/${tool.id}:`, err);
      return;
    }
    // Track the tool's extension as recently used (pet-panel search's
    // 最近使用 chip row). Success-only: a failed open never touched a
    // window. toolWindowStore.open is the single open path for every
    // third-party tool (the `extension.openTool.*` commands route here),
    // main-window realm — where petStore persist + broadcast live.
    usePetStore.getState().recordRecentTool(extensionId);
    // The panel changes owners on every open. A detached tool can also
    // return to the shared panel after its native window was closed.
    set(({ windows }) => ({
      windows: [
        ...windows.filter((w) =>
          w.label !== label && !(w.extensionId === extensionId && w.toolId === tool.id),
        ),
        { label, extensionId, toolId: tool.id, title },
      ],
    }));
  },

  close: async (label) => {
    if (!isTauri()) return;
    // The shared popup must survive close on all platforms. Only
    // ordinary detached windows use native close.
    if (label === 'extension-tool-panel') {
      const { invoke } = await import('@tauri-apps/api/core');
      // A page or builtin can take over the panel without going through
      // this store. Deactivating a detached tool must not hide that page.
      const owner = get().windows.find((w) => w.label === label);
      const current = await invoke<{ extensionId: string } | null>('get_last_extension_tool')
        .catch(() => null);
      if (!owner || !get().windows.includes(owner)) return;
      if (owner.extensionId !== current?.extensionId) {
        get().remove(label);
        return;
      }
      await invoke('hide_extension_tool_window', { label }).catch(
        (err: unknown) => {
          console.warn(`[extension-host] failed to hide tool window "${label}":`, err);
        },
      );
      get().remove(label);
      return;
    }
    const { Window } = await import('@tauri-apps/api/window');
    const existing = await Window.getByLabel(label);
    if (existing) {
      await existing.close().catch((err: unknown) => {
        console.warn(`[extension-host] failed to close tool window "${label}":`, err);
      });
    }
    get().remove(label);
  },

  closeAllForExtension: async (extensionId) => {
    const toClose = get()
      .windows.filter((w) => w.extensionId === extensionId)
      .map((w) => w.label);
    await Promise.all(toClose.map((l) => get().close(l)));
  },

  remove: (label) =>
    set({ windows: get().windows.filter((w) => w.label !== label) }),
}));

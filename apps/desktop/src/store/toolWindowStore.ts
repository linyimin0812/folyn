/**
 * Tool-window state.
 *
 * Tracks open extension tool windows (singleton per tool: one Tauri
 * `WebviewWindow` per `<extension>/<tool>` — reopening focuses the
 * existing window instead of creating a second one). The store is the
 * runtime side of the `tools` contribution point; `registerExtensionTools`
 * (services/extension-host/toolAdapter.ts) opens windows via this store
 * when the user invokes an "Open: <tool>" command.
 *
 * On extension deactivate, the adapter's disposable calls `closeAllForExtension`
 * so all of that extension's tool windows are destroyed in the same pass that
 * reaps commands + containers.
 *
 * State management conventions (see .trellis/spec/desktop/frontend/state-
 * management.md): granular selectors, `getState()` for imperative code
 * (Tauri event listeners in App.tsx), no whole-store subscriptions.
 */

import { create } from 'zustand';
import { isTauri } from '@/utils/platform';
import { useExtensionPageStore } from '@/store/extensionPageStore';
import { usePetStore } from '@/store/petStore';
import type { ToolContribution } from '@folyn/extension-host';

/** macOS check inline (the keybindingAdapter pattern) — the hide-not-
 *  destroy lifecycle is macOS-only; other platforms keep destroying. */
const isMacOS = (): boolean =>
  typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform);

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
    // ponytail: window creation is routed through the Rust
    // `open_extension_tool_window` command so the fullscreen close handling and
    // the per-tool fullscreen memory stay in one place (Rust). The Rust side
    // reopens a tool in the fullscreen state it was closed in, and the
    // app-level on_window_event does the fullscreen-aware close (exit
    // fullscreen → wait for the transition → destroy) that avoids the black
    // fullscreen Space macOSPrivateApi leaves behind on a
    // destroy-mid-transition.
    // Creation is intentionally NOT done via the JS `WebviewWindow`
    // constructor: a JS `once('tauri://close-requested')` listener on a
    // cross-window handle registers an event target on the isolated extension
    // webview, which is exactly the "callback silently dropped" case — Tauri
    // routes the window event to the source window's webview context, which
    // for isolated extension webviews has no Tauri APIs — so any close/cleanup
    // logic hung off that listener never runs. Routing creation through Rust
    // keeps the close handling where it can actually fire.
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
    usePetStore.getState().recordRecentExtension(extensionId);
    set({
      windows: get().windows.some((w) => w.label === label)
        ? get().windows
        : [...get().windows, { label, extensionId, toolId: tool.id, title }],
    });
  },

  close: async (label) => {
    if (!isTauri()) return;
    // ponytail: macOS pet-panel lifecycle — extension tool windows are
    // class-swapped into NSPanels and destroying one on the user-close path
    // throws an uncatchable Obj-C exception (the crash we hit twice). The
    // Rust command HIDES the window instead; reopening re-surfaces the same
    // singleton. Destroying is still fine on Windows/Linux.
    if (isMacOS()) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('hide_extension_tool_window', { label }).catch(
        (err: unknown) => {
          console.warn(`[extension-host] failed to hide tool window "${label}":`, err);
        },
      );
      get().remove(label);
      return;
    }
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const existing = await WebviewWindow.getByLabel(label);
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

// Pet host routing helpers (PRD: extract-pet-host-bridge-from-app).
//
// Pure async functions (no React) that route `pet://menu-action` and
// `pet://bubble-action` events to the main-window store actions / Tauri
// invoke / emit calls. Lifted verbatim from App.tsx :257-378 so behavior is
// unchanged; App.tsx still owns the inline copy until PR2 swaps it for
// `usePetHostBridge()`. The router is main-window-only — it reads
// navStore/petStore/editorStore/etc. and calls main-window services
// (editorIoService) that secondary windows do not own.
//
// Spec: tauri-window-patterns.md (pet:// event channels, window isolation),
// hook-guidelines.md (data fetching via store getState + service functions).

import type { ExtensionOpenOptions, PetMenuAction } from '@/components/pet/PetContextMenu';
import type { PetBubbleActionEvent } from '@/components/pet/PetBubbleApp';
import { useNavStore } from '@/store/navStore';
import { usePetStore } from '@/store/petStore';
import { useSearchStore } from '@/store/searchStore';
import { useCommandPaletteStore } from '@/store/commandPaletteStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useExtensionPageStore } from '@/store/extensionPageStore';
import { extensionDisplayName } from '@/store/extensionStore';
import * as editorIoService from './editorIoService';

/** Focus the main editor window (show + setFocus). Swallows errors so a
 *  missing `core:window:allow-*` permission or a non-Tauri env does not
 *  break the routing path. Mirrors App.tsx `focusMain`. */
async function focusMain(): Promise<boolean> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    await win.show();
    await win.setFocus();
    return true;
  } catch {
    return false;
  }
}

/**
 * Open a popup-enabled extension page in the pet-style floating popup
 * (`extension-tool-panel`) without switching to the main window. Returns
 * false (after warning) when the command rejects so callers can fall back to
 * the main-window page navigation. Records the extension id for the pet
 * panel's 最近使用 row on success.
 */
async function openExtensionPagePopup(
  extensionId: string,
  pageId: string,
  title: string,
): Promise<boolean> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_extension_page_window', {
      extensionId,
      pageId,
      title,
      extensionName: extensionDisplayName(extensionId, title),
    });
    usePetStore.getState().recordRecentTool(extensionId);
    return true;
  } catch (err) {
    console.warn(
      '[pet-host] open extension page popup failed, falling back to main window:',
      err,
    );
    return false;
  }
}

/** Resolve against the live registry. A popup handoff must land on its
 * own page, even if another page registered first or the extension changed. */
async function openExtensionInMain(extensionId: string, pageId?: string): Promise<boolean> {
  if (extensionId.startsWith('builtin:')) {
    const { getCommand } = await import('@/services/commandRegistry');
    const command = getCommand(`panel.${extensionId.slice('builtin:'.length)}`);
    if (!command || command.enabled?.() === false) return false;
    await command.run();
  } else {
    const page = useExtensionPageStore.getState().pages.find((candidate) =>
      candidate.id.startsWith(`ext:${extensionId}.`) && (!pageId || candidate.id === pageId),
    );
    if (!page) return false;
    useNavStore.getState().setCurrentPage(page.id);
  }
  if (!(await focusMain())) return false;
  usePetStore.getState().recordRecentTool(extensionId);
  return true;
}

/** Route a `pet://menu-action` payload. Verbatim port of App.tsx `handleAction`
 *  (:272-343): each action dispatches to store actions / services and focuses
 *  the main editor so it comes forward. */
export async function routePetMenuAction(
  action: PetMenuAction,
  size?: '50' | '75' | '100' | '125' | '150',
  opacity?: '25' | '50' | '75' | '100',
  clickThrough?: boolean,
  commandId?: string,
  extensionId?: string,
  options: ExtensionOpenOptions = {},
): Promise<void> {
  switch (action) {
    case 'show-main':
      await focusMain();
      break;
    case 'hide-pet':
      // Toggle the pet visibility. The tray menu surfaces this as a
      // `CheckMenuItem` (checked = pet hidden) — mirroring the click-through
      // toggle pattern; the pet right-click popup uses a plain `MenuItem`
      // because you can't right-click a hidden pet. Both paths route through
      // this single handler. `toggle_pet_mode` (Rust) reads `pet.is_visible()`
      // and flips it, then emits `pet://visibility-changed` which syncs the
      // store. The optimistic `setPetModeEnabled` below mirrors the flip so
      // the UI updates before the round-trip lands.
      {
        const currentlyVisible = usePetStore.getState().petModeEnabled;
        usePetStore.getState().setPetModeEnabled(!currentlyVisible);
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          await invoke('toggle_pet_mode');
        } catch {
          // Non-fatal; the menu bar item can still toggle it off.
        }
      }
      break;
    case 'set-pet-size': {
      const level = size ?? '100';
      usePetStore.getState().setPetSize(level);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        // Rust resizes the pet window + updates the shared size state so
        // the next right-click menu pre-checks the new radio item.
        await invoke('set_pet_size', { level });
        // Notify the pet window to re-clamp its position + re-scale the
        // mascot SVG (the pet window owns its own store instance + sprite
        // layer, so the main window cannot resize them directly).
        const { emit } = await import('@tauri-apps/api/event');
        await emit('pet://size-changed', { size: level });
      } catch {
        // Non-fatal; the settings still persisted, next launch restores.
      }
      break;
    }
    case 'set-pet-opacity': {
      const level = opacity ?? '100';
      usePetStore.getState().setPetOpacity(level);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        // Rust sets the pet NSWindow alpha + updates the shared opacity
        // state so the next right-click menu pre-checks the new radio item.
        await invoke('set_pet_opacity', { level });
      } catch {
        // Non-fatal; the settings still persisted, next launch restores.
      }
      break;
    }
    case 'toggle-pet-click-through': {
      const next = clickThrough ?? !usePetStore.getState().petClickThrough;
      usePetStore.getState().setPetClickThrough(next);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('set_pet_click_through', { enabled: next });
      } catch {
        // Non-fatal; the settings still persisted, next launch restores.
      }
      break;
    }
    case 'exit-app':
      try {
        // Flush persisted settings BEFORE invoking exit_app — Rust
        // `app.exit(0)` terminates the process before the reply is
        // delivered, so any pending debounced write (300ms in
        // storageClient) would be dropped. The window-close path is
        // covered by App.tsx's onCloseRequested listener; this covers
        // the pet right-click "退出应用" menu item.
        const { persistNow } = await import('../store/settingsPersistence');
        await persistNow();
        const { invoke } = await import('@tauri-apps/api/core');
        // Rust `exit_app` calls `app.exit(0)` — the process terminates
        // before the reply can be delivered, so this await never resolves.
        await invoke('exit_app');
      } catch {
        // Non-fatal; the user can still quit via the macOS app menu bar
        // (Folyn → Quit Folyn) if the invoke fails.
      }
      break;
    // ── Pet-panel launcher actions (PR1). Dispatched by the pet-panel
    // launcher grid via the same `pet://menu-action` channel. Each action
    // that targets the main editor focuses it so the editor comes forward. ──
    case 'global-search':
      useSearchStore.getState().openPanel();
      await focusMain();
      break;
    case 'command-palette':
      useCommandPaletteStore.getState().toggle();
      await focusMain();
      break;
    case 'toggle-theme':
      useAppearanceStore.getState().toggleTheme();
      await focusMain();
      break;
    case 'open-ai-settings':
      // Secondary windows (e.g. the voice-orb caption link) emit this because
      // they cannot touch the main window's navStore directly (separate JS
      // realm). Routing here in the main window sets the page
      // + tab and focuses the editor so the user lands on model-services
      // settings (the chat/LLM tab — voice CTAs are about chat config).
      useNavStore.getState().setCurrentPage('settings');
      useNavStore.getState().setSettingsTab('models');
      await focusMain();
      break;
    case 'open-cli-settings':
      // AiPanel's embedded banner emits this when Ask/Agent mode has no CLI
      // path configured. Same shape as open-ai-settings but lands on the
      // CLI tab so the user can set the adapter binary path.
      useNavStore.getState().setCurrentPage('settings');
      useNavStore.getState().setSettingsTab('cli');
      await focusMain();
      break;
    case 'run-command':
      // Pet-panel search → run a registered command in the main window
      // (the panel is a separate realm whose store instances cannot execute
      // main-window commands). `runCommand` falls back to the registry when
      // the id isn't in the current palette list, so any registered command
      // works. Focus main so the user sees the effect — EXCEPT the inbox
      // popup command: it opens the extension-tool popup, which floats over
      // the user's current app without activation (the same reason the
      // open-extension-tool case below skips focusMain). Focusing main here
      // would both app-switch and risk a focus race that blur-closes the
      // just-opened popup.
      if (commandId) {
        const { useCommandPaletteStore } = await import('@/store/commandPaletteStore');
        useCommandPaletteStore.getState().runCommand(commandId);
      }
      if (commandId !== 'action.open-inbox') {
        await focusMain();
      }
      break;
    case 'open-extensions-settings':
      // Pet-panel search → open the Extensions settings tab in the main window.
      useNavStore.getState().setCurrentPage('settings');
      useNavStore.getState().setSettingsTab('extensions');
      await focusMain();
      break;
    case 'open-extension-tool':
      if (extensionId && options.target === 'main') {
        let opened = false;
        try {
          opened = await openExtensionInMain(extensionId, options.pageId);
        } catch (error) {
          console.warn('[pet-host] Cannot open extension in main window', error);
        }
        if (options.requestId) {
          const { emit } = await import('@tauri-apps/api/event');
          await emit('pet://extension-main-result', { requestId: options.requestId, opened });
        }
        break;
      }
      if (extensionId) {
        if (extensionId === 'builtin:translation') {
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('open_extension_tool_window', {
              extensionId: 'builtin:translation',
              toolId: 'translation',
              entry: 'builtin',
              title: 'Translation',
              extensionName: extensionDisplayName('builtin:translation', 'Translation'),
            });
            // Track as recently used (pet-panel search's 最近使用 chip row).
            usePetStore.getState().recordRecentTool('builtin:translation');
          } catch (err) {
            // Non-fatal — mirrors the other invoke branches; the user can
            // retry from the panel search.
            console.warn('[pet-host] open builtin translation tool failed:', err);
          }
          break;
        }
        // Same story for the built-in inbox popup (PRD
        // 09-19-inbox-command-popup): no on-disk extension, no
        // `extension.openTool.*` command — route to the registered
        // `action.open-inbox` command, whose run() opens the window AND
        // records the recent-extension entry (single owner of that open).
        if (extensionId === 'builtin:inbox') {
          const { runCommand } = await import('@/services/commandRegistry');
          await runCommand('action.open-inbox');
          break;
        }
        if (extensionId.startsWith('builtin:') && await openExtensionInMain(extensionId)) {
          break;
        }
        const { getCommands, runCommand } = await import('@/services/commandRegistry');
        const toolCmd = getCommands().find((c) =>
          c.id.startsWith(`extension.openTool.${extensionId}.`),
        );
        if (toolCmd) {
          await runCommand(toolCmd.id);
          break;
        }
        // Prefer a window tool, then the first popup-enabled page. A
        // normal page remains available if opening the popup fails.
        const pages = useExtensionPageStore.getState().pages.filter(
          (page) => page.id.startsWith(`ext:${extensionId}.`),
        );
        const popup = pages.find((page) => page.popup);
        if (popup && await openExtensionPagePopup(extensionId, popup.id, popup.title)) break;
        if (pages.length) {
          await openExtensionInMain(extensionId, popup?.id);
          break;
        }
      }
      useNavStore.getState().setCurrentPage('settings');
      useNavStore.getState().setSettingsTab('extensions');
      await focusMain();
      break;
  }
}

/** Route a `pet://bubble-action` jump. Handles four event types:
 *  - `navigate`: title click with a target → main-window navigation.
 *  - `action`: named action button → caller-defined behavior (the main window
 *    routes by `target.kind` to file / task / external-path / extension-page).
 *  - `launch`: open an external URL or macOS app via `open_external`. If the
 *    app isn't on the whitelist, the Rust command returns `not_in_whitelist`
 *    and we emit `pet://bubble-authorize-request` so the bubble shows its
 *    authorize UI.
 *  - `authorize`: user approved an unwhitelisted app. `mode = 'whitelist'`
 *    writes the app to the store; both modes retry the launch with the app
 *    in the effective whitelist for this one call. */
export async function routePetBubbleAction(
  event: PetBubbleActionEvent,
): Promise<void> {
  // ponytail: branch on type first. Launch + authorize don't carry target,
  // so the legacy target.kind routing is only for navigate/action.
  if (event.type === 'launch') {
    await handleLaunch(event);
    return;
  }
  if (event.type === 'authorize') {
    await handleAuthorize(event);
    return;
  }
  const target = event.target;
  if (!target) {
    await focusMain();
    return;
  }
  switch (target.kind) {
    case 'file':
    case 'task': {
      const name = target.id.split('/').pop() || target.id;
      await editorIoService.openFile(target.id, name);
      await focusMain();
      break;
    }
    case 'external-path': {
      // Pet-panel search path mode (PRD 11-28-open-external-path): route the
      // typed absolute path through the shared external-open router (dir →
      // Files-panel external folder, file → external tab) — the same funnel
      // the OS dialog / drag-drop / "Open With" entry points use. The router
      // itself lands on the editor page; focus the window so the open is
      // visible from the pet panel.
      await editorIoService.openExternalPaths([target.id]);
      await focusMain();
      break;
    }
    case 'extension-page': {
      // Extension notification bubble → open an extension-contributed page.
      // The id is the full nav id (`ext:<extensionId>.<pageId>`); check the
      // registry so a dangling id (extension deactivated / typo) degrades to
      // a plain window-focus instead of the ExtensionPageView's null render.
      // Popup-opted pages (`popup: true`, e.g. 示例面板) open in the pet-style
      // floating popup instead of switching the host app to the main window;
      // only if the popup open fails do they fall back to main-window nav.
      const page = useExtensionPageStore
        .getState()
        .pages.find((entry) => entry.id === target.id);
      if (page?.popup === true) {
        // Extension ids are kebab-case (no dots), so the first dot after
        // `ext:` separates the extension id from the page id.
        const rest = target.id.startsWith('ext:') ? target.id.slice(4) : '';
        const dot = rest.indexOf('.');
        const extensionId = dot > 0 ? rest.slice(0, dot) : '';
        if (
          extensionId &&
          (await openExtensionPagePopup(extensionId, page.id, page.title))
        ) {
          return;
        }
      }
      if (page) useNavStore.getState().setCurrentPage(target.id);
      await focusMain();
      break;
    }
  }
}

/** Invoke `open_external` and emit an authorize-request back to the bubble if
 *  the app isn't whitelisted. Swallows errors so a non-Tauri env doesn't
 *  crash the routing path. */
async function handleLaunch(event: PetBubbleActionEvent): Promise<void> {
  if (!event.launch) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const { emit } = await import('@tauri-apps/api/event');
    const whitelist = usePetStore.getState().bubbleAppWhitelist;
    const result = await invoke<{ status: string; app?: string; reason?: string }>(
      'open_external',
      { target: event.launch, whitelist },
    );
    if (result.status === 'not_in_whitelist' && result.app) {
      await emit('pet://bubble-authorize-request', {
        app: result.app,
        launch: event.launch,
        source: event.source,
      });
    }
  } catch {
    // Non-fatal — the bubble stays open; user can retry.
  }
}

/** Authorize an unwhitelisted app, then retry the launch with the app in the
 *  effective whitelist for this one call. `mode = 'whitelist'` also writes
 *  to the store so future launches succeed without re-authorizing. */
async function handleAuthorize(event: PetBubbleActionEvent): Promise<void> {
  if (!event.authorize || !event.launch) return;
  const { app, mode } = event.authorize;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    // For 'once' mode we still need to allow this one attempt — pass the app
    // in the whitelist for this call only. For 'whitelist' mode we persist
    // AND pass in this call.
    const current = usePetStore.getState().bubbleAppWhitelist;
    const effective = current.includes(app) ? current : [...current, app];
    await invoke('open_external', { target: event.launch, whitelist: effective });
    if (mode === 'whitelist') {
      usePetStore.getState().addBubbleAppToWhitelist(app);
    }
  } catch {
    // Non-fatal — the bubble stays open; user can retry.
  }
}

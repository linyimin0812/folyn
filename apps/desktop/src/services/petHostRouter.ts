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

import type { PetMenuAction } from '@/components/pet/PetContextMenu';
import type { PetBubbleActionEvent } from '@/components/pet/PetBubbleApp';
import { useNavStore } from '@/store/navStore';
import { usePetStore } from '@/store/petStore';
import { useSearchStore } from '@/store/searchStore';
import { useCommandPaletteStore } from '@/store/commandPaletteStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useAiStore } from '@/store/aiStore';
import { useExtensionPageStore } from '@/store/extensionPageStore';
import * as editorIoService from './editorIoService';

/** Focus the main editor window (show + setFocus). Swallows errors so a
 *  missing `core:window:allow-*` permission or a non-Tauri env does not
 *  break the routing path. Mirrors App.tsx `focusMain`. */
async function focusMain(): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    await win.show();
    await win.setFocus();
  } catch {
    // Non-fatal.
  }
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
      // Secondary windows (voice-orb caption link, pet-panel chat CTA) emit
      // this because they cannot touch the main window's navStore directly
      // (separate JS realm). Routing here in the main window sets the page
      // + tab and focuses the editor so the user lands on model-services
      // settings (the chat/LLM tab — pet/voice CTAs are about chat config).
      useNavStore.getState().setCurrentPage('settings');
      useNavStore.getState().setSettingsTab('models');
      await focusMain();
      break;
    case 'open-cli-settings':
      // pet-panel AiPanel banner emits this when Ask/Agent mode has no CLI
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
      // Pet-panel search → open a extension's tool window (popup). The panel is a
      // separate realm whose command registry lacks extension commands (extensions
      // are activated in the main window), so it sends the extension id and the
      // MAIN window resolves the registered "Open: <tool>" command. No
      // focusMain on success — on macOS the Rust `open_extension_tool_window`
      // builds the window with .focused(false) (build() surfaces it via
      // `orderFront:`, not `makeKeyAndOrderFront:`) and raises it to
      // ScreenSaver level, so it appears over the user's current app WITHOUT
      // activating Folyn (singleton: reuses an existing window of the same
      // tool instead of creating a duplicate). Calling focusMain here would
      // switch the user into the Folyn app — the very app-switch this path
      // must avoid. Extensions without a window tool fall back to their
      // contributed page (if any), then to the Extensions settings tab. A
      // builtin PANEL id (`builtin:activity` …) is resolved BEFORE those two:
      // it is neither an on-disk tool nor a page, it is a `panel.<name>`
      // command of the main window.
      if (extensionId) {
        // ponytail: the built-in translation popup is NOT an on-disk
        // extension — there is no `extension.openTool.*` command for it. Invoke
        // the window open directly (PRD 09-18-translation-popup-refactor):
        // the extension-tool host renders the builtin TranslationPanel for
        // this payload instead of an iframe, so `entry`/`title` only need to
        // identify the tool (the title feeds the iframe title attribute on the
        // third-party path; the builtin branch never reads it).
        if (extensionId === 'builtin:translation') {
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('open_extension_tool_window', {
              extensionId: 'builtin:translation',
              toolId: 'translation',
              entry: 'builtin',
              title: 'Translation',
            });
            // Track as recently used (pet-panel search's 最近使用 chip row).
            usePetStore.getState().recordRecentExtension('builtin:translation');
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
        // AI chat is a builtin TOOL with no on-disk extension either (PRD
        // 12-11-pet-chat-tool-popup): the pet-panel launcher's pinned tile
        // emits `open-extension-tool builtin:ai-chat` and the popup renders
        // PetChatToolHost instead of an iframe. NOT recorded as recently used
        // — it is a default-pinned tile, and the recents row would then show
        // the same tool twice.
        if (extensionId === 'builtin:ai-chat') {
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('open_extension_tool_window', {
              extensionId: 'builtin:ai-chat',
              toolId: 'chat',
              entry: 'builtin',
              title: 'AI Chat',
            });
          } catch (err) {
            console.warn('[pet-host] open builtin AI chat tool failed:', err);
          }
          break;
        }
        // Builtin PANELS (activity / sessions / knowledge — the built-in
        // extensions in `extensionStore.BUILTIN_PANEL_DEFS`) are on-disk-less
        // entities like the three special cases above, but unlike them they are
        // opened by a plain `panel.<name>` command in the MAIN window (the same
        // command `PetPanelSearchResults` emits via `run-command`). Without this
        // channel a builtin panel sitting in `recentExtensionIds` would fall
        // through to the Extensions settings tab when its tile is clicked — so
        // the channel has to exist BEFORE the panel can ever be recorded as
        // recently used (a missing channel is the R8 bug). The `focusMain()`
        // matches the `run-command` case: a panel lives in the main window, so
        // it must surface. Only `builtin:` ids are considered — a normal
        // extension has no `panel.<id>` command and falls through untouched.
        if (extensionId.startsWith('builtin:')) {
          const panelCmdId = `panel.${extensionId.replace(/^builtin:/, '')}`;
          const { getCommand, runCommand } = await import('@/services/commandRegistry');
          if (getCommand(panelCmdId)) {
            await runCommand(panelCmdId);
            // Record the builtin id (not the panel command) so the 最近使用 tile
            // resolves through the same petPanelRecents path as every other
            // entry and re-enters this very branch on click.
            usePetStore.getState().recordRecentExtension(extensionId);
            await focusMain();
            break;
          }
        }
        const { getCommands, runCommand } = await import('@/services/commandRegistry');
        const toolCmd = getCommands().find((c) =>
          c.id.startsWith(`extension.openTool.${extensionId}.`),
        );
        if (toolCmd) {
          await runCommand(toolCmd.id);
          break;
        }
        // Third party extensions can also contribute a PAGE instead of a
        // window tool (registered in `extensionPageStore` with a nav id of
        // `ext:<extensionId>.<pageId>`). Such an extension is searchable but
        // has no `extension.openTool.*` command, so its only openable surface
        // is that page. Looked up AFTER the tool command: a window tool is the
        // more direct "open this extension", a page is the fallback surface.
        // `pages` only appends (register preserves relative order), so
        // `find` returns the first page the extension registered — a stable
        // choice when it contributes several.
        const page = useExtensionPageStore
          .getState()
          .pages.find((p) => p.id.startsWith(`ext:${extensionId}.`));
        if (page) {
          useNavStore.getState().setCurrentPage(page.id);
          // Record the EXTENSION id, not the page nav id: the 最近使用 tile
          // resolves an extension's icon/name from `extensionStore.rows` and
          // re-enters this case with the extension id, exactly like the window
          // tool and builtin entries do.
          usePetStore.getState().recordRecentExtension(extensionId);
          await focusMain();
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
 *    routes by `target.kind` to chat/file).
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
    case 'chat':
      // A notification bubble targeting a pet-chat session: switch the session
      // in-store, then open the AI chat TOOL popup — the chat is no longer a
      // pet-panel body mode (PRD 12-11-pet-chat-tool-popup), so this is the
      // same path the 已固定 tile takes. No focusMain: the popup surfaces
      // itself without activating Folyn.
      useAiStore.getState().switchSession(target.id);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('open_extension_tool_window', {
          extensionId: 'builtin:ai-chat',
          toolId: 'chat',
          entry: 'builtin',
          title: 'AI Chat',
        });
      } catch {
        // Non-fatal — session still switched in-store.
      }
      break;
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
      // Extension notification bubble → jump to an extension-contributed
      // page. The id is the full nav id (`ext:<extensionId>.<pageId>`);
      // check the registry so a dangling id (extension deactivated / typo)
      // degrades to a plain window-focus instead of the ExtensionPageView's
      // null render.
      const registered = useExtensionPageStore
        .getState()
        .pages.some((page) => page.id === target.id);
      if (registered) useNavStore.getState().setCurrentPage(target.id);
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

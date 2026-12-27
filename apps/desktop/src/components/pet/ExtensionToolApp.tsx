/**
 * ExtensionToolApp — the extension popup, pet-panel style: sandboxed tool
 * windows, builtin tool hosts, and full-page extension pages.
 *
 * Detached windows reuse the content and settings sync with native window
 * controls. Only the shared popup mounts the panel lifecycle below.
 *
 * Hosts the `extension-tool-panel` window (statically declared in
 * tauri.conf.json, converted to an NSPanel at setup — the same machinery as
 * the pet panels, which is why it floats over every app/Space like the pet
 * popup does). This route is the window's content:
 *
 *  - a pet-panel-style chrome: borderless window with a rounded body, a
 *    draggable title bar (pointerdown → `extension_tool_start_drag`), and
 *    the pet-panel window controls (pin / maximize / close);
 *  - for `builtin:translation` (PRD 09-18-translation-popup-refactor) and
 *    `builtin:inbox` (PRD 09-19-inbox-command-popup): React content instead
 *    of an iframe — `TranslationToolHost` / `InboxToolHost` mirror the stores
 *    these realms need (providers, file tree, locale) and render the embedded
 *    panels. The builtin payloads still flow through the same eval /
 *    get_last_extension_tool fallback; all chrome + window behaviors stay
 *    shared below;
 *  - for `kind: "page"` (pet-panel search → page-contributing extension with
 *    no window tool, e.g. 数据库): `ExtensionPageHost` activates that trusted
 *    extension in this realm and renders its full `contributes.pages[]` page
 *    body. The page owns the area below the popup titlebar; the pet search
 *    path no longer switches the main window to the extension page;
 *  - otherwise an `<iframe sandbox="allow-scripts">` loading the extension's
 *    tool entry from `folyn-extension://localhost/<ext>/<entry>` — the same
 *    origin-isolated scheme the dynamic tool windows used, so the
 *    permission-checked fetch-RPC bridge keeps working unchanged (the
 *    `extension-rpc-request` event is global; the MAIN window's listener
 *    dispatches and responds — this window needs no RPC wiring).
 *
 * Title-bar semantics mirror PetPanelApp (the user asked for "和桌宠弹窗
 * 一样"):
 *  - drag: header pointerdown → extension_tool_start_drag (tao's
 *    startDragging no-ops from async IPC context; the custom command
 *    synthesizes a LeftMouseDown and enters the native drag loop);
 *  - pin (置顶): when NOT pinned, a `tauri://blur` (user clicks another
 *    app) hides the popup; pinned keeps it on screen (e.g. diff-viewer
 *    side-by-side use). macOS `surface_extension_tool_panel` makes the
 *    nonactivating panel key AND politely activates Folyn (no visible
 *    jump in float mode), so focus/blur events flow like the pet panel's.
 *    Not persisted across reopens.
 *  - fullscreen (全屏): `extension_tool_set_fullscreen` — a TRUE fullscreen
 *    that fills the CURRENT display and sits above the menu bar (tao's
 *    `toggleMaximize` cannot do that on a borderless panel: primary screen
 *    work area only). While fullscreen the titlebar stays visible (the only
 *    way out) but the drag handle is inert;
 *  - close (×): `hide_extension_tool_window` — never destroyed, reopen
 *    re-surfaces the same window (pet-panel lifecycle); leaves fullscreen
 *    first so the next show is a normal window;
 *  - Esc: for tool/builtin payloads, two-step — in fullscreen it leaves
 *    fullscreen, otherwise it hides the popup. For a full-page payload the
 *    page's own Esc interactions win first (editable fields + open
 *    dialog/menu/listbox overlays never dismiss the popup; otherwise the
 *    popup dismisses only after the event was not `preventDefault`ed).
 *    Keyboard reaches this webview only while Folyn is the active
 *    app (macOS routing) — the surface's polite activation covers the
 *    opened-from-panel path. If focus is inside the sandboxed iframe the
 *    keystroke stays there; clicking the titlebar re-arms it.
 *
 * The tool payload arrives via Rust `webview.eval` — a DOM CustomEvent with
 * the payload on `window.__extensionToolOpen` (NOT the Tauri app-event
 * system: `listen()` for app events in this webview never resolved).
 * Window-scoped events (`tauri://blur`) DO work. A mount-time
 * `get_last_extension_tool` fetch covers a webview reload that wiped the
 * window global but not the Rust-side cache.
 *
 * Window transparency (pet-panel's own fix): `pet_make_transparent` on
 * mount re-asserts NSWindow opaque=NO + backgroundColor=clearColor +
 * WKWebView drawsBackground=NO — wry's create-time KVC on the
 * WKWebviewConfiguration doesn't stick.
 *
 * Theme + settings ownership (PRD 12-11 R12): both live HERE, in the shell,
 * not in the builtin tool hosts. The chrome styles (`.ext-tool-titlebar`
 * etc., pet.css) read `var(--panel)` / `var(--brd)`, which resolve from
 * `<html data-theme>` — a value only `useTheme()` writes. With the call in
 * the builtin hosts instead, the IFRAME branch had none: opening a builtin
 * tool then switching to a third-party tool left the stale `data-theme`
 * from the previous host while the extension page rendered its own light
 * theme (dark header + light content), and a main-window theme switch never
 * reached this window at all. Owning it in the shell covers both branches
 * and overwrites any stale attribute on mount. Same reasoning for the
 * `pet://settings-updated` sync: without it `appearanceStore.theme` never
 * updates in this realm, so `useTheme()` would not re-run on a switch.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X, Pin, PinOff, Square, Copy, ExternalLink, AppWindow } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { Window as NativeWindow } from '@tauri-apps/api/window';
import { emit } from '@tauri-apps/api/event';
import { PERSIST_KEYS_TRANSLATION, useTranslationStore } from '@/store/translationStore';
import { isTauri } from '@/utils/platform';
import { hydrateAllStores, markSettingsHydrated } from '@/store/settingsPersistence';
import { useTheme } from '@/hooks/useTheme';
import { useProviderMirror } from '@/hooks/useProviderMirror';
import { extensionAssetUrl } from '@/services/extension-host/extensionUrl';
import { TranslationToolHost } from '@/components/translation/TranslationToolHost';
import { InboxToolHost } from './InboxToolHost';
import { openPopupInMain } from './openPopupInMain';
import { ExtensionPageHost } from './ExtensionPageHost';

/** Payload of the `extension-tool://open` event (Rust → this window). */
interface ExtensionToolOpenPayload {
  /** `page` = full-page extension popup (pet search → page-contributing
   *  extension); absent/`tool` = the original extension tool popup. */
  kind?: 'tool' | 'page';
  extensionId: string;
  /** Tool payload fields (absent for a page payload). */
  toolId?: string;
  entry?: string;
  title?: string;
  /** Full nav id of a page contribution, e.g. `ext:folyn-database.database`. */
  pageId?: string;
  /** Registered main page for a separate window tool from the same extension. */
  mainPageId?: string;
  /** Code-dir change fingerprint (name+size+mtime fold, Rust-side). Keys
   *  the sandboxed iframe: unchanged → re-surface the running page (state
   *  kept, no flicker); changed (re-install / update) → iframe remounts and
   *  the new code loads. Without it the hide-not-destroy lifecycle replays
   *  stale code forever. */
  fingerprint?: string;
}

function isPagePayload(
  payload: ExtensionToolOpenPayload | null,
): payload is ExtensionToolOpenPayload & { kind: 'page'; pageId: string } {
  return payload?.kind === 'page' && typeof payload.pageId === 'string' && payload.pageId.length > 0;
}

const PANEL_LABEL = 'extension-tool-panel';

/** Grace window (ms) after an open — blur events within this window are
 *  ignored by the auto-hide listener. The surface's polite app activation
 *  and the iframe's onLoad focus re-assert fire spurious tauri://blur
 *  events that would instantly dismiss the just-opened popup (the "chip
 *  click opens nothing" bug). Real user blurs land well after. */
const OPEN_GRACE_MS = 300;

/** Toggle the global Escape hot key used while a pinned popup is blurred.
 *  macOS routes keydown only to the active app, so an unfocused pinned popup
 *  cannot receive a DOM Escape; the Rust command registers a Carbon hot key
 *  instead. Focused popups keep normal DOM Escape handling (page inputs and
 *  menus win). */
function setEscapeShortcut(enabled: boolean): void {
  if (!isTauri()) return;
  void invoke('extension_tool_set_escape_shortcut', { enabled }).catch((err: unknown) => {
    console.warn('[extension-tool] escape shortcut toggle failed:', err);
  });
}

/** Built-in tool ids whose payload renders React content inside this popup
 *  instead of the origin-isolated sandbox iframe — the translation popup
 *  (PRD 09-18-translation-popup-refactor) and the inbox popup (PRD
 *  09-19-inbox-command-popup). Third-party extension ids are kebab-case
 *  (no colons), so they can never collide with the `builtin:` prefix. */
const BUILTIN_TOOL_IDS = new Set([
  'builtin:translation',
  'builtin:inbox',
]);

function isBuiltinToolId(extensionId: string): boolean {
  return BUILTIN_TOOL_IDS.has(extensionId);
}

export function ExtensionToolApp() {
  // Theme ownership for this window: `data-theme` (+ the code-highlight
  // `<style>`) is written here for BOTH branches — builtin React content and
  // the sandboxed extension iframe. See the header comment for why this must
  // not live in the builtin hosts.
  useTheme();

  // ── Cross-window provider config sync ──
  // Provider config (`~/.folyn/providers/`) is loaded by the MAIN window and
  // is NOT part of any persisted settings slice, so `hydrateAllStores` below
  // cannot restore `aiConfigStore.providerSettings` / `customerProviders` in
  // this realm — they would stay empty. Everything that enumerates models
  // reads them: the builtin translation panel's PairSelector AND the host
  // `ai.pairs()` capability that trusted extension pages call. Without this
  // mirror the full-page extension popup (数据库) reports
  // 「尚未配置可用模型」 even though the main window has providers working.
  // Owned by the SHELL (like `useTheme` and the settings sync) so all three
  // branches share one mirror — the page branch mounts no builtin host.
  useProviderMirror();

  // ── Cross-window settings sync ──
  // This window is a separate JS realm with its own store instances, so
  // `appearanceStore.theme` (and everything else the chrome/content reads)
  // stays at its module-load default until the main window's
  // `pet://settings-updated` broadcast arrives — and that broadcast alone is
  // not enough: the startup one fires BEFORE this webview mounts (the popup
  // opens on user action). Register the listener, then emit
  // `pet://settings-request` and the main window's usePetHostBridge answers
  // with the current merged blob. `hydrateAllStores` writes appearanceStore
  // → `useTheme()` above re-runs → the chrome follows a live theme switch
  // (the iframe branch included: the iframe keeps its own theme, but the
  // window chrome stays consistent instead of going stale).
  // `markSettingsHydrated` flips the persist gate so this window's own
  // setters write through. Mirrors InboxToolHost / TranslationToolHost
  // exactly (same channel, same discipline) — the builtin hosts keep their
  // OTHER wiring but no longer duplicate this one.
  useEffect(() => {
    if (!isTauri()) return undefined;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');
        const un = await listen<Record<string, unknown>>(
          'pet://settings-updated',
          (event) => {
            if (!event.payload) return;
            hydrateAllStores(event.payload);
            markSettingsHydrated();
          },
        );
        if (disposed) un();
        else unlisten = un;
        // Skip the request if we already unmounted mid-await.
        if (!disposed) await emit('pet://settings-request', {});
      } catch (err) {
        console.warn('[extension-tool] settings-updated listener failed:', err);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // A detach moves this exact webview. Keep ToolContent in the same React
  // slot so removing the popup controls never remounts a page or iframe.
  // History state only handles a later explicit reload of a detached window.
  const restored = window.history.state?.detachedTool as
    | { label: string; payload: ExtensionToolOpenPayload }
    | undefined;
  const [detachedLabel, setDetachedLabel] = useState<string | null>(restored?.label ?? null);
  const [tool, setTool] = useState<ExtensionToolOpenPayload | null>(restored?.payload ?? null);
  // ponytail: grace window after an open — the surface's polite app
  // activation, the iframe's onLoad focus re-assert, and the extension
  // page's own autofocus all make the webview's focus churn right after
  // the popup surfaces, which tao reports as tauri://blur. Without this
  // grace the blur-auto-hide kills the popup in its first ~300ms
  // (the "chip click opens nothing" bug). Real user blurs (clicking
  // another app) land well after this window. Set to Date.now() on every
  // tool payload arrival (handler / pre-mount global / fetch fallback).
  const openedAtRef = useRef(0);
  const handoff = useRef<ExtensionToolOpenPayload | null>(null);
  const [handoffError, setHandoffError] = useState<'main' | 'detach' | null>(null);
  // Stamp the open time on every tool payload arrival — the blur listener
  // (below) reads this to skip blur events within OPEN_GRACE_MS.
  const markOpened = useCallback(() => {
    openedAtRef.current = Date.now();
    handoff.current = null;
    setHandoffError(null);
  }, []);

  // True fullscreen (fills the CURRENT display, above the menu bar) — owned
  // by the `extension_tool_set_fullscreen` command. tao's `toggleMaximize`
  // is NOT used: on a borderless window it falls back to the primary
  // screen's WORK AREA (menu bar/Dock excluded, secondary display ignored),
  // and its simple-fullscreen sibling cannot cover the menu bar from the
  // panel's Dock level. Ref + state so the mount-once Esc/blur listeners
  // read fresh values.
  const [isFullscreen, setIsFullscreen] = useState(false);
  const isFullscreenRef = useRef(false);
  const isPageRef = useRef(false);
  isPageRef.current = isPagePayload(tool);

  /** Leave fullscreen if (and only if) we are in it. The Rust side restores
   *  the saved frame/level/presentationOptions, so calling it when windowed
   *  is harmless — but the guard avoids pointless IPC. */
  const exitFullscreen = useCallback(async () => {
    if (!isTauri() || !isFullscreenRef.current) return;
    isFullscreenRef.current = false;
    setIsFullscreen(false);
    try {
      await invoke('extension_tool_set_fullscreen', { enabled: false });
    } catch (err) {
      console.warn('[extension-tool] exit-fullscreen failed:', err);
    }
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (!isTauri()) return;
    const next = !isFullscreenRef.current;
    try {
      await invoke('extension_tool_set_fullscreen', { enabled: next });
      isFullscreenRef.current = next;
      setIsFullscreen(next);
    } catch (err) {
      console.warn('[extension-tool] toggle-fullscreen failed:', err);
    }
  }, []);
  // Pin (置顶): when pinned, blur (clicking another app) does NOT hide the
  // popup. Unpinned by default — clicking another app dismisses it; the pin
  // button keeps it up (e.g. diff-viewer side-by-side use). Kept as a
  // state/ref pair so the mount-once blur listener reads fresh state without
  // re-subscribing. (The pet PANEL dropped its own pin/maximize controls in
  // PRD 12-11 R6 — this extension-tool popup is a separate window and keeps
  // them.)
  const [isPinned, setIsPinned] = useState(false);
  const isPinnedRef = useRef(false);

  const { t } = useTranslation();

  useEffect(() => {
    if (!isTauri() || detachedLabel) return undefined;
    let cancelled = false;
    let receivedPayload = false;
    // The tool payload arrives via Rust `webview.eval` — a DOM CustomEvent
    // with the payload on `window.__extensionToolOpen`. Handle both
    // orderings: the eval can land before this mount (read the global
    // directly) or after (the CustomEvent).
   const handler = () => {
     const p = (window as unknown as Record<string, unknown>)[
       '__extensionToolOpen'
     ] as ExtensionToolOpenPayload | undefined;
     if (p) {
        receivedPayload = true;
        // Switching to another tool drops the popup out of true fullscreen
        // first — the next show must be a normal window (R3).
        void exitFullscreen();
        markOpened();
        setTool(p);
     }
   };
   window.addEventListener('extension-tool-open', handler);
   // In case the eval ran before mount:
   const pre = (window as unknown as Record<string, unknown>)[
     '__extensionToolOpen'
     ] as ExtensionToolOpenPayload | undefined;
   if (pre) {
      receivedPayload = true;
      markOpened();
      setTool(pre);
   }
   // Mount-time fetch fallback (covers a webview reload that wiped the
   // window global but not the Rust-side cache).
   (async () => {
     try {
       const last = await invoke<ExtensionToolOpenPayload | null>(
         'get_last_extension_tool',
       );
       if (!cancelled && !receivedPayload && last) {
          markOpened();
          setTool((prev) => prev ?? last);
       }
     } catch {
       // Non-fatal: the eval/global paths normally carry the payload.
     }
   })();
    // Window transparency (the pet-panel's fix for the gray square corners).
    (async () => {
      try {
        await invoke('pet_make_transparent', { label: PANEL_LABEL });
      } catch {
        // Non-fatal: the open path re-asserts it after every surface.
      }
    })();
   return () => {
     cancelled = true;
     window.removeEventListener('extension-tool-open', handler);
   };
  }, [markOpened, exitFullscreen, detachedLabel]);

  const close = useCallback(async (restoreFocus = true) => {
    // The replacement host mounts while the panel is hidden. A late blur
    // from the previous tool must not dismiss its next launch.
    if (!isTauri() || detachedLabel || openedAtRef.current === 0) return;
    const pending = handoff.current;
    if (restoreFocus) handoff.current = null;
    // A pinned popup's global Escape hot key must not outlive the popup.
    setEscapeShortcut(false);
    // Leave true fullscreen first so the next open is a normal window and
    // no elevated (above-menu-bar) window survives the hide.
    await exitFullscreen();
    if (!restoreFocus && handoff.current !== pending) return;
    try {
      await invoke('hide_extension_tool_window', {
        label: PANEL_LABEL,
        ...(!restoreFocus && { restoreFocus: false }),
      });
    } catch (err) {
      console.warn('[extension-tool] hide failed:', err);
    }
  }, [exitFullscreen, detachedLabel]);

  const togglePin = useCallback(() => {
    const next = !isPinnedRef.current;
    isPinnedRef.current = next;
    setIsPinned(next);
    if (!next) setEscapeShortcut(false);
  }, []);

  // Unpinned blur-auto-hide: a user click on another app resigns key →
  // tauri://blur → hide. Pinned: stay on screen. Windows: this window never
  // becomes key there (focus:false, no set_focus path), so no blur fires
  // and the listener is inert — the window stays until closed.
  useEffect(() => {
    if (!isTauri() || detachedLabel) return undefined;
    let unBlur: (() => void) | undefined;
    let unFocus: (() => void) | undefined;
    let disposed = false;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const target = { target: { kind: 'Window' as const, label: PANEL_LABEL } };
       const un = await listen('tauri://blur', () => {
          // Either destination can focus before the handoff completes.
          if (handoff.current) return;
          // Skip blur events within the grace window after an open —
          // the surface's polite app activation + the iframe's onLoad
          // focus re-assert fire spurious blurs that would instantly
          // dismiss the just-opened popup (the "chip click opens
          // nothing" bug). Real user blurs land well after.
          if (Date.now() - openedAtRef.current < OPEN_GRACE_MS) return;
          if (!isPinnedRef.current) {
            void close();
          } else {
            // Pinned and unfocused: register a global Escape hot key so Esc
            // still closes the floating popup while another app is active.
            setEscapeShortcut(true);
            // Pinned: no auto-hide, but the same dialog must not be covered
            // — leave true fullscreen (an above-menu-bar window would sit
            // above the dialog) and drop below it while it runs (restore on
            // tauri://focus).
            void exitFullscreen();
            void invoke('extension_tool_lower_if_dialog', { label: PANEL_LABEL }).catch(
              (err: unknown) => console.warn('[extension-tool] lower-if-dialog failed:', err),
            );
          }
       }, target);
        // Re-gaining key (a modal dialog the hide guard dropped us below
        // just ended, or any re-focus): float back to the Dock level.
        // Idempotent when the level was never lowered.
        const unFocusLocal = await listen('tauri://focus', () => {
          if (handoff.current) return;
          // Back in focus: DOM Escape handling owns the key again.
          setEscapeShortcut(false);
          // Never re-assert the Dock level while in TRUE fullscreen — the
          // Rust command deliberately raised the window above the menu bar,
          // and the Dock level would let the menu bar/Dock back over it.
          if (isFullscreenRef.current) return;
          void invoke('extension_tool_restore_level', { label: PANEL_LABEL }).catch(
            (err: unknown) => console.warn('[extension-tool] restore level failed:', err),
          );
        }, target);
        if (disposed) { un(); unFocusLocal(); }
        else { unBlur = un; unFocus = unFocusLocal; }
      } catch (err) {
        console.warn('[extension-tool] blur listener failed:', err);
      }
    })();
    return () => {
      disposed = true;
      unBlur?.();
      unFocus?.();
      setEscapeShortcut(false);
    };
  }, [close, exitFullscreen, detachedLabel]);

  // Global Escape from the pinned-but-unfocused hot key (registered on blur
  // above). Mirrors the DOM handler's dismiss path: true fullscreen leaves
  // fullscreen first, everything else closes the popup.
  useEffect(() => {
    if (!isTauri() || detachedLabel) return undefined;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const un = await listen('extension-tool://escape', () => {
          if (handoff.current) return;
          if (isFullscreenRef.current) {
            void exitFullscreen();
          } else {
            void close();
          }
        });
        if (cancelled) un();
        else unlisten = un;
      } catch (err) {
        console.warn('[extension-tool] escape listener failed:', err);
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [close, exitFullscreen, detachedLabel]);

  // Esc: two-step — in fullscreen the first Esc only leaves fullscreen (the
  // next one hides the popup), so a user never loses the popup because they
  // pressed Esc while it filled the screen.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !detachedLabel && !handoff.current) {
        if (isPageRef.current) {
          // A full-page extension has its own Esc interactions (menus,
          // dialogs, filters, inline editors). If the key was pressed inside
          // an editable field or while a page overlay is open, the first Esc
          // belongs to the page — never dismiss the popup out from under a
          // closing menu. Otherwise let the page's handlers run first and
          // only dismiss when nothing claimed the key (handlers that call
          // preventDefault, e.g. CodeMirror completion).
          const target = e.target instanceof Element ? e.target : null;
          const inEditable = Boolean(
            target?.closest(
              'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
            ),
          );
          const overlayOpen = Boolean(
            document.querySelector(
              '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"]',
            ),
          );
          if (inEditable || overlayOpen) return;
          window.setTimeout(() => {
            if (e.defaultPrevented) return;
            if (isFullscreenRef.current) {
              void exitFullscreen();
            } else {
              void close();
            }
          }, 0);
          return;
        }
        e.preventDefault();
        if (isFullscreenRef.current) {
          void exitFullscreen();
        } else {
          void close();
        }
      }
      // This realm is a separate webview — the main window's App.tsx Cmd/Ctrl+A
      // fallback (for native input/textarea) never fires here, and Tauri's Edit
      // menu deliberately has no Select All item (it would shadow CodeMirror's
      // Mod-a in the main window). Same guard as App.tsx, scoped to this window.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        const el = e.target as HTMLElement | null;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          e.preventDefault();
          el.select();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [close, exitFullscreen, detachedLabel]);

  // ── Drag handle ──
  // Calls the custom `extension_tool_start_drag` command (NOT
  // `getCurrentWindow().startDragging()`): tao's macOS `drag_window`
  // forwards `NSApp.currentEvent` to `performWindowDragWithEvent:`, and by
  // the time the async IPC lands the current event is no longer the
  // mouseDown — performWindowDrag then silently no-ops (returns Ok, window
  // never moves). The custom command synthesizes a LeftMouseDown at the
  // current mouseLocation and enters the native modal drag loop.
  const headerPointerDown = useCallback(async (e: React.PointerEvent) => {
    if (e.button != null && e.button !== 0) return;
    if (!isTauri()) return;
    // Fullscreen pins the window to the screen — dragging is disabled.
    if (isFullscreenRef.current) return;
    // Re-assert the open-hand cursor at press time: the synthesized
    // mouseDown + performWindowDrag modal loop can reset the OS cursor to
    // the arrow — set it AFTER the drag loop returns too (the loop blocks
    // inside `extension_tool_start_drag` until the mouse is released, so
    // the post-invoke set lands after release, restoring grab while the
    // pointer is still over the titlebar).
    void invoke('pet_set_cursor', { kind: 'grab' }).catch(() => {});
    try {
      await invoke('extension_tool_start_drag');
      void invoke('pet_set_cursor', { kind: 'grab' }).catch(() => {});
    } catch (err) {
      console.warn('[extension-tool] start_drag failed:', err);
    }
  }, []);

  const suppressDrag = useCallback((e: React.PointerEvent) => {
    // Prevent the header drag handler from firing on the control buttons.
    e.stopPropagation();
  }, []);

  // ── Hover cursor ──
  // CSS `cursor: grab` flickers on this non-key nonactivating panel (the
  // webview's hover→cursor update is unreliable until the window is key —
  // same root cause documented on `pet_set_cursor`). Belt-and-braces with
  // the CSS: on titlebar enter, set the OS cursor to the open hand via the
  // existing `pet_set_cursor` command; on leave, back to the arrow.
  const titlebarEnter = useCallback(() => {
    // No grab affordance in fullscreen (the window cannot be dragged).
    if (isFullscreenRef.current) return;
    void invoke('pet_set_cursor', { kind: 'grab' }).catch(() => {});
  }, []);
  const titlebarLeave = useCallback(() => {
    void invoke('pet_set_cursor', { kind: 'arrow' }).catch(() => {});
  }, []);

  const pagePayload = isPagePayload(tool) ? tool : null;
  const mainPageId = pagePayload?.pageId ?? tool?.mainPageId;
  const translation = tool?.extensionId === 'builtin:translation';
  const openInWindow = async (target: 'main' | 'detach') => {
    if (!tool || handoff.current) return;
    handoff.current = tool;
    setHandoffError(null);
    try {
      if (target === 'detach') {
        await exitFullscreen();
        if (handoff.current !== tool) return;
        // Hide the popup chrome synchronously before the native window moves
        // and surfaces the live view, so the titlebar cannot flash during the
        // handoff or while the shared popup closes.
        const root = document.documentElement;
        root.classList.add('is-detaching-tool');
        try {
          const label = await invoke<string>('detach_extension_tool', { payload: tool });
          flushSync(() => {
            setDetachedLabel(label);
            window.history.replaceState({
              ...window.history.state, detachedTool: { label, payload: tool },
            }, '');
          });
        } finally {
          root.classList.remove('is-detaching-tool');
        }
        return;
      }
      if (translation) {
        // Only a main-app handoff crosses into a different JS realm.
        const state = useTranslationStore.getState();
        await emit('pet://settings-updated', Object.fromEntries(
          PERSIST_KEYS_TRANSLATION.map((key) => [key, state[key]]),
        ));
      }
      if (handoff.current !== tool) return;
      const opened = await openPopupInMain(tool.extensionId, mainPageId);
      if (handoff.current !== tool) return;
      if (opened) await close(false);
      else setHandoffError(target);
    } catch (err) {
      if (handoff.current === tool) setHandoffError(target);
      console.warn('[extension-tool] Window handoff failed', err);
    } finally {
      if (handoff.current === tool) handoff.current = null;
    }
  };

  return (
    <div className={`ext-tool-root${detachedLabel ? ' is-detached' : isFullscreen ? ' is-fullscreen' : ''}`}>
      {!detachedLabel && (
        <div
          className="ext-tool-titlebar"
          onPointerDown={headerPointerDown}
          onMouseEnter={titlebarEnter}
          onMouseLeave={titlebarLeave}
          role="banner"
        >
          {/* No title text (user request) — pet-panel titlebar layout:
              controls only, right-aligned; the whole bar is the drag handle. */}
          <div
            className="ext-tool-controls"
            onPointerDown={suppressDrag}
          >
            {handoffError && (
              <span role="alert">
                {handoffError === 'main' ? t('pet:extensionTool.mainFailed') : t('pet:extensionTool.detachFailed')}
              </span>
            )}
            {tool && (
              <button
                type="button"
                className="ext-tool-ctrl"
                aria-label={t('pet:extensionTool.detach')}
                title={t('pet:extensionTool.detach')}
                onClick={() => void openInWindow('detach')}
              >
                <AppWindow size={14} />
              </button>
            )}
            {(translation || mainPageId) && (
              <button
                type="button"
                className="ext-tool-ctrl"
                aria-label={t('pet:extensionTool.openMain')}
                title={translation ? t('pet:extensionTool.openMain') : t('pet:extensionTool.openSeparate')}
                onClick={() => void openInWindow('main')}
              >
                <ExternalLink size={14} />
              </button>
            )}
            <button
              type="button"
              className={`ext-tool-ctrl${isPinned ? ' is-active' : ''}`}
              aria-label={isPinned ? '取消置顶' : '置顶'}
              title={isPinned ? '取消置顶（点击外部时隐藏）' : '置顶（点击外部时保持显示）'}
              aria-pressed={isPinned}
              onClick={() => togglePin()}
            >
              {isPinned ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
            <button
              type="button"
              className={`ext-tool-ctrl${isFullscreen ? ' is-active' : ''}`}
              aria-label={
                isFullscreen
                  ? t('pet:extensionTool.exitFullscreen')
                  : t('pet:extensionTool.fullscreen')
              }
              title={
                isFullscreen
                  ? t('pet:extensionTool.exitFullscreen')
                  : t('pet:extensionTool.fullscreen')
              }
              aria-pressed={isFullscreen}
              onClick={() => void toggleFullscreen()}
            >
              {isFullscreen ? <Copy size={13} /> : <Square size={13} />}
            </button>
            <button
              type="button"
              className="ext-tool-ctrl ext-tool-ctrl-close"
              aria-label="关闭"
              title="关闭"
              onClick={() => { void close(); }}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
      <ToolContent
        tool={tool}
        onClose={() => {
          // getCurrentWindow() still names the original panel after reparent.
          if (detachedLabel) void NativeWindow.getByLabel(detachedLabel).then((win) => win?.close());
          else void close();
        }}
      />
    </div>
  );
}

function ToolContent({ tool, onClose }: {
  tool: ExtensionToolOpenPayload | null;
  onClose: () => void;
}) {
  const pagePayload = isPagePayload(tool) ? tool : null;
  // Same URL shape as the main-window sandbox loader
  // (sandboxLoader.ts) — extensionAssetUrl picks the WebView2
  // `http://folyn-extension.localhost` form on Windows (the raw scheme://
  // URL is an external protocol there and the sandboxed iframe navigation
  // gets blocked). Only third-party tools load an iframe — the builtin
  // popups (translation, inbox) render React content (TranslationToolHost /
  // InboxToolHost), so src stays undefined there.
  const iframeSrc = tool && !pagePayload && !isBuiltinToolId(tool.extensionId) && tool.entry
    ? extensionAssetUrl(tool.extensionId, tool.entry)
    : undefined;

  return pagePayload ? (
    <ExtensionPageHost
      key={`${pagePayload.extensionId}:${pagePayload.pageId}`}
      extensionId={pagePayload.extensionId}
      pageId={pagePayload.pageId}
      title={pagePayload.title ?? pagePayload.extensionId}
      onClose={onClose}
    />
  ) : tool?.extensionId === 'builtin:translation' ? (
    <TranslationToolHost />
  ) : tool?.extensionId === 'builtin:inbox' ? (
    <InboxToolHost />
  ) : iframeSrc ? (
    <iframe
      key={`${iframeSrc}#${tool?.fingerprint ?? ''}`}
      src={iframeSrc}
      title={tool?.title ?? 'Extension tool'}
      sandbox="allow-scripts"
      className="ext-tool-iframe"
      onLoad={() => {
        // The iframe's document (extension page, often with autofocus
        // or a focus() call of its own) steals the WKWebView's focused
        // DOCUMENT on load — keydown events then route into the iframe
        // realm, and this window's Esc keydown listener never fires.
        // Re-assert the OUTER document's focus right after the iframe
        // settles so Esc works from the start.
        window.focus();
      }}
    />
  ) : (
    <div className="ext-tool-empty">
      Waiting for a tool…
    </div>
  );
}

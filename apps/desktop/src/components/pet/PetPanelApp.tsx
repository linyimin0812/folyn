import { useCallback, useEffect, useRef, useState } from 'react';
import { PhysicalPosition, PhysicalSize, Position, Size } from '@tauri-apps/api/dpi';
import { useTranslation } from 'react-i18next';
import { Square, Copy, Pin, PinOff, X } from 'lucide-react';
import { isTauri } from '@/utils/platform';
import { currentWindowScaleFactor } from '@/utils/windowScale';
import { usePetStore } from '@/store/petStore';
import { hydrateAllStores, markSettingsHydrated } from '@/store/settingsPersistence';
import type { Locale } from '@/i18n';
import {
  clampPanelPosition,
  computePanelPosition,
  resolvePanelSize,
  PET_PANEL_SIZE_VERSION,
  type PetWorkArea,
} from './petPosition';
import { AiPanel } from '@/components/ai/AiPanel';
import { PetSearchRecents } from './PetSearchRecents';
import { PetPanelSearchResults } from './PetPanelSearchResults';
import {
  isPetPathModeQuery,
  PetPathSearchResults,
  type PetPathSearchResultsHandle,
} from './PetPathSearchResults';
import { usePathQuery } from '@/hooks/usePathQuery';
import { useVaultStore } from '@/store/vaultStore';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useExternalFolderStore } from '@/store/externalFolderStore';
import { useExternalFileStore } from '@/store/externalFileStore';
import type { ExternalFilesSnapshot } from '@/store/externalFilesBroadcast';
import { startPetChatMirror } from '@/store/petChatSessions';
import { useModelRegistryStore } from '@/store/modelRegistryStore';
import { useDisableAutoCapitalize } from '@/hooks/useDisableAutoCapitalize';
import { installExternalLinkInterceptor } from '@/services/externalLinks';
import type {
  CustomProviderDef,
  ProviderSettings,
} from '@/services/providers/providerConfigStorage';
import type { Model } from '@/services/modelRegistry/types';

interface PetCursorProbeResult {
  cursor_x: number;
  cursor_y: number;
  window_x: number;
  window_y: number;
  main_fullscreen: boolean;
}

interface PetPanelSizePayload {
  width: number;
  height: number;
}

/** Position-persist poll interval — mirrors the pet window's pattern. */
const PANEL_PERSIST_INTERVAL_MS = 800;

/**
 * PetPanelApp — mounted only in the `pet-panel` Tauri window (see main.tsx
 * `#/pet-panel` route switch). Hosts the unified search box (files /
 * commands / extensions) above the embedded `AiPanel` chat. The built-in
 * translation panel and the Inbox are NOT tabs anymore — translation lives
 * in the standalone `extension-tool-panel` popup (PRD
 * 09-18-translation-popup-refactor), reached from the search results as the
 * “翻译（弹窗）” row, and the Inbox opens as the “Open Inbox” command into
 * the same `extension-tool-panel` popup (PRD
 * 09-19-inbox-command-popup). While a query is non-empty the body shows the
 * search results instead of the chat; clearing it unmounts the results —
 * this releases the chat's `CliAdapter` mid-stream, which is acceptable per
 * the PRD's Out-of-Scope "stream-interrupt resume" rule.
 *
 * Lifecycle:
 *  - Close button (×) → invoke `pet_panel_hide` to hide the window.
 *  - Esc key → same.
 *  - The pet's left-click handler (PetApp.tsx) toggles this window via
 *    `pet_panel_show` / `pet_panel_hide`; this component only owns the
 *    in-panel dismiss paths.
 *  - Header title bar is the drag handle (left-button `onPointerDown` →
 *    `getCurrentWindow().startDragging()`); the window-control buttons
 *    inside it stop propagation so they never trigger a drag.
 *  - The window is `resizable: true` (edges are OS-draggable). Position and
 *    size are persisted to `petStore` (`petPanelX/Y/Width/Height`) via
 *    a periodic poll, and restored on mount — so the panel reappears where
 *    the user last left it instead of snapping back to the pet's corner.
 *
 * The window itself is declared in `tauri.conf.json` with `visible:false`,
 * `alwaysOnTop:true`, `skipTaskbar:true`, `decorations:false`,
 * `transparent:false` (panel is opaque), `resizable:true`,
 * `minWidth:280`, `minHeight:360`. Its capability file is
 * `capabilities/pet-panel.json` (grants `allow-start-dragging`,
 * `allow-outer-position`, etc.). The body background override lives in
 * `pet.css` (scoped via `is-pet-panel-window` on `<html>`).
 */
export function PetPanelApp() {
  // The panel is a separate Tauri window (separate JS realm) — the main
  // window's global auto-capitalize-off observer never reaches this realm,
  // so the search box / chat input here need their own.
  useDisableAutoCapitalize();

  // ponytail: same reason as useDisableAutoCapitalize — the main window's
  // external-link interceptor doesn't cross realms, so this window's AiPanel
  // chat needs its own or external links hijack the panel webview.
  useEffect(() => installExternalLinkInterceptor(), []);

  // Unified search (files / commands / extensions) — the input sits at the
  // top of the panel; while a query is non-empty the body shows the results
  // instead of the chat.
  const [searchQuery, setSearchQuery] = useState('');
  // Whether focus (caret) is inside the search area (input or a recents
  // chip). Drives the 最近使用 row below the search box (PRD
  // 09-19-pet-search-recents): visible while the search box is focused,
  // hidden when the caret sits in the chat input (or anywhere outside the
  // search area). Focus-tracking is area-scoped, not input-scoped: clicking
  // a chip moves focus to the chip button — an input-only check would hide
  // the row mid-click.
  const [isSearchFocused, setSearchFocused] = useState(false);
  // ponytail: drives the CSS opacity/transform transition on
  // `.pet-panel-root`. The webview persists across shows (no re-mount), so
  // the fade-in has to be class-driven by an explicit event rather than a
  // mount-only @keyframes. `applyPanelFrame` (PetApp.tsx) emits
  // `pet://panel-fade-in` AFTER the post-show frame re-assert; this listener
  // flips `is-visible` on → CSS transitions opacity 0→1 + scale 0.98→1 over
  // 180ms from the stable final frame.
  const [isVisible, setVisible] = useState(false);
  const { t } = useTranslation();
  const setPetPanelPosition = usePetStore((s) => s.setPetPanelPosition);
  const setPetPanelSize = usePetStore((s) => s.setPetPanelSize);
  // Imperative keyboard controls for the search results (Arrow/Enter).
  const searchResultsRef = useRef<PetPathSearchResultsHandle>(null);
  // Search input element — focused when the panel is summoned via the
  // global shortcut (`pet://panel-focus-search`), so the user can type
  // immediately. See the listener below.
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Path mode (PRD 11-28-open-external-path): path-shaped queries switch the
  // body to the path results (resolution + completions, shared
  // pathInputService pipeline). `isPetPathModeQuery` reserves the older
  // `/`-prefix extension browse convention, and the `enabled` gate keeps the
  // hook idle for queries that stay in extension mode. The mode is derived
  // from the query on every render — backspacing below the path prefix
  // returns to normal search automatically.
  const pathMode = isPetPathModeQuery(searchQuery);
  const { resolution, completions } = usePathQuery(searchQuery, {
    enabled: pathMode,
  });

  const hidePanel = useCallback(async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('pet_panel_hide');
    } catch (err) {
      console.warn('[pet-panel] hide failed:', err);
    }
  }, []);

  // Toggle the panel between its saved size and the work-area (macOS
  // green-button zoom). `isMaximized` drives the icon toggle and the
  // `isMaximizedRef` mirror gates the 800ms persistence poll below (don't
  // persist the OS-zoomed frame — it would clobber the saved default size
  // on next open).
  //
  // ponytail: no `onResized` listener / initial `isMaximized()` fetch. The
  // panel is `decorations:false` — the ONLY maximize path is this button
  // (no native green dot), so setting state on toggle is sufficient. An
  // `onResized` listener was tried but a `vi.mock('@tauri-apps/api/window')`
  // mount-time dynamic import desynced Vitest's mock cache and broke the
  // existing drag test; the extra sync wasn't worth the test fragility.
  const [isMaximized, setIsMaximized] = useState(false);
  const isMaximizedRef = useRef(false);
  // Pin ("置顶"): when pinned, clicking outside the panel does NOT hide it.
  // The focus-loss auto-hide below reads `isPinnedRef` so a mount-once
  // effect can gate on the latest value without re-subscribing. Ephemeral
  // — NOT persisted (a stale pin across restarts would surprise the user;
  // the panel always opens unpinned).
  const [isPinned, setIsPinned] = useState(false);
  const isPinnedRef = useRef(false);
  const togglePin = useCallback(() => {
    const next = !isPinnedRef.current;
    isPinnedRef.current = next;
    setIsPinned(next);
  }, []);
  // Tracks whether the panel has actually gained focus since it was shown.
  // Guards the show-time transient blur from `pet_panel_show`'s
  // `set_focus()` (which can emit a spurious focus=false mid-activation):
  // only hide on a focus=false that follows a real focus-gained.
  const panelFocusedRef = useRef(false);
  // Rust's focus_panel SetFocus(child) (Windows) fires a spurious
  // `tauri://blur` (tao reads focus moving off the top-level HWND down to
  // the WebView2 child as the panel losing focus). That blur would trip the
  // blur-auto-hide below → flash-close. Rust emits `pet://panel-refocusing`
  // BEFORE the SetFocus (same webview event loop, FIFO) so this flag arms in
  // time; the blur listener ignores blurs while it's set. Cleared on the
  // next real `tauri://focus`, or a safety timeout (see the listener below).
  const refocusingRef = useRef(false);
  const refocusingTimeoutRef = useRef<number | null>(null);
  // True after pet://panel-focus-search fires: re-run .focus() on the search
  // input once the webview actually gains Win32 focus (tauri://focus),
  // because .focus() runs BEFORE Rust's async SetFocus(child) lands — the
  // DOM activeElement is set (isInputFocused=true) but no caret shows until
  // the webview has Win32 focus. Cleared on first re-focus.
  const pendingSearchFocusRef = useRef(false);
  const toggleFullscreen = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().toggleMaximize();
      const mx = await getCurrentWindow().isMaximized();
      isMaximizedRef.current = mx;
      setIsMaximized(mx);
    } catch (err) {
      console.warn('[pet-panel] toggle-maximize failed:', err);
    }
  }, []);

  const handleSearchDone = useCallback(() => {
    void hidePanel();
  }, [hidePanel]);

  // Esc key dismisses the panel.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void hidePanel();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [hidePanel]);

  // ponytail: show-fade is driven by `pet://panel-fade-in` (emitted by
  // `applyPanelFrame` in PetApp.tsx AFTER the post-show frame re-assert) and
  // hide-reset is driven by `pet://panel-fade-out` (emitted by `pet_panel_hide`
  // in Rust on actual hide). Both are explicit events — NOT `tauri://focus`.
  //
  // The previous onFocusChanged + isVisible() check was unreliable during
  // the app activation that `set_focus()` (in pet_panel_show) triggers:
  // `isVisible()` could return false momentarily mid-activation →
  // setVisible(false) interrupted the fade-in transition → 忽隐忽现 (flicker:
  // appear, vanish, reappear). The explicit fade-out event fires ONLY on
  // actual hide, so the fade-in is never interrupted.
  //
  // File-upload (NSOpenPanel steals key window → blur, panel still visible)
  // does NOT emit fade-out → panel stays at opacity:1, no blank. Same for
  // app deactivation (blur without hide).
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen('pet://panel-fade-out', () => {
          // Panel just hid — reset the focus gate so the next show's
          // set_focus() transient blur can't fire a hide before the real
          // focus-gained arrives.
          panelFocusedRef.current = false;
          setVisible(false);
        });
      } catch (err) {
        console.warn('[pet-panel] panel-fade-out listener failed:', err);
      }
    })();
    return () => {
      void unlisten?.();
    };
  }, []);

  // ── Provider config sync ──
  // The embedded AiPanel's model selector reads `aiConfigStore.providerSettings`
  // + `customerProviders` + `modelRegistryStore.modelsByProvider`, which live
  // in ~/.folyn/providers/ and are loaded by the MAIN window (secondary
  // windows lack fs ACL). The main window broadcasts them on
  // `pet://providers-updated` (startProvidersBroadcast in App.tsx); without
  // this the panel would show "configure a model" even though providers are
  // configured, and `useEnabledPairs().hasAny` stays false → the ChatInput
  // textarea is `disabled` and the user cannot type. Mirrors the
  // pet://file-tree-updated listener.
  //
  // Request-response: the main window's initial emit fires at App.tsx mount
  // time, BEFORE this panel's listener registers (the panel opens on user
  // click, long after startup). If the provider config is already loaded and
  // stable, no aiConfigStore change fires to push it again — so we emit
  // `pet://providers-request` after registering, and the main window re-emits
  // the current snapshot (startProvidersBroadcast listens for it). Mirrors the
  // `pet://file-tree-request` pattern below.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');
        unlisten = await listen<{
          providerSettings?: Record<string, ProviderSettings>;
          customerProviders?: Record<string, CustomProviderDef>;
          modelsByProvider?: Record<string, Model[]>;
          extensionPair?: { provider: string; model: string } | null;
        }>('pet://providers-updated', (event) => {
          const p = event.payload ?? {};
          if (p.providerSettings) {
            useAiConfigStore.setState({
              providerSettings: p.providerSettings,
            });
          }
          if (p.customerProviders) {
            useAiConfigStore.setState({
              customerProviders: p.customerProviders,
            });
          }
          if (p.modelsByProvider) {
            useModelRegistryStore.setState({
              modelsByProvider: p.modelsByProvider,
            });
          }
          if (p.extensionPair !== undefined) {
            useAiConfigStore.setState({ extensionPair: p.extensionPair });
          }
        });
        // Request the current snapshot (the initial emit was missed).
        await emit('pet://providers-request', {});
      } catch (err) {
        console.warn('[pet-panel] providers-updated listener failed:', err);
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // ── Pet chat session sync (pet-panel ↔ main window) ──
  // The embedded AiPanel uses the shared `useAiStore`, but this window is a
  // separate JS realm whose store starts empty — the main window is the
  // single source of truth for pet chat sessions (stored separately from
  // its main AI panel under ~/.folyn/pet-chat/); this window mirrors them and
  // forwards its local mutations back so pet-chat sessions persist across
  // restart WITHOUT sharing the main AI panel's sessions. Mirrors the
  // file-tree / providers mirror pattern above. (The panel's fs ACL is no
  // longer appdata-scoped — see capabilities/pet-panel.json — but the mirror
  // stays: cross-realm writes would race the main window's store.)
  useEffect(() => {
    const stop = startPetChatMirror();
    return () => stop();
  }, []);

  // ── Show-fade trigger (decoupled from focus) ──
  // Listens for `pet://panel-fade-in` emitted by `applyPanelFrame` AFTER the
  // post-show frame re-assert completes. This guarantees the CSS opacity/scale
  // transition starts from the stable final rect, not mid-re-assert. The `pet`
  // window emits via global `emit` (ACL: `core:event:allow-emit` on `pet`);
  // this `listen` is ACL-allowed via `core:event:allow-listen` on `pet-panel`.
  //
  // Also re-arms the outside-click auto-hide gate (`panelFocusedRef = true`).
  // On Windows, `hide()` does NOT always reset tao's internal `is_focused`
  // flag (a hidden window gets no WM_KILLFOCUS when focus goes cross-process),
  // so the next `show()` + `set_focus()` finds the flag already `true` and
  // tao's `set_focused(true)` returns `active_focus_changed=false` → NO
  // `tauri://focus` event is emitted. `panelFocusedRef` thus stays `false`
  // (reset on the prior fade-out), so the first real `tauri://blur` when the
  // user clicks elsewhere is guarded out → the unpinned panel doesn't close.
  // This is exactly the Windows-only "reopen breaks blur-auto-hide" bug
  // (first open worked because the flag started false). Setting the gate
  // here — on the explicit, always-fired show event, AFTER the show-time
  // transient blur window (which passes during `pet_panel_show` / the
  // post-show re-assert, all before this event) — fixes it without
  // re-introducing flash-close: the blur listener is window-scoped to
  // `pet-panel`, so only the panel's OWN blur fires, and that only happens
  // when the user actually clicks away. macOS is unaffected (its
  // non-activating NSPanel emits focus reliably).
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen('pet://panel-fade-in', () => {
          // The panel webview lives across shows, so the search query would
          // otherwise survive a close → reopen. The popup search is
          // ephemeral — clear it every time the panel is shown again.
          setSearchQuery('');
          // Re-arm the blur-auto-hide gate (see block comment above).
          panelFocusedRef.current = true;
          setVisible(true);
        });
      } catch (err) {
        console.warn('[pet-panel] panel-fade-in listener failed:', err);
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // ── Shortcut-summon: focus the search box ──
  // The global-shortcut path (`openPetPanelAtCursor` in PetApp.tsx) emits
  // `pet://panel-focus-search` AFTER `pet://panel-fade-in`. By then
  // `pet_panel_show` has run `set_focus()` + `makeFirstResponder(wkwebview)`,
  // so the panel is the key window and the webview is first responder —
  // `.focus()` on the input lands and receives keystrokes immediately
  // (Spotlight/Raycast behavior). The click path does NOT emit this, so the
  // default chat tab keeps its existing focus ("ask mode").
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let unrefocus: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen('pet://panel-focus-search', () => {
          searchInputRef.current?.focus();
          // .focus() ran before Rust's async SetFocus(child) gave the webview
          // Win32 focus — the caret won't show yet. Re-arm so tauri://focus
          // (below) re-focuses the input once the webview is truly focused.
          pendingSearchFocusRef.current = true;
        });
        // Rust's focus_panel emits pet://panel-refocusing BEFORE set_focus() —
        // it arms this guard so the spurious blur(s) from set_focus() AND the
        // later async SetFocus(child) (which fires blur when focus moves off
        // the top-level HWND down to the WebView2 child) are ignored by the
        // blur-auto-hide below. NOT cleared on tauri://focus (that arrives
        // mid-churn, before the final blur, so clearing it there re-exposes
        // the blur → flash); only the 800ms safety timeout clears it.
        unrefocus = await listen('pet://panel-refocusing', () => {
          refocusingRef.current = true;
          if (refocusingTimeoutRef.current != null) {
            window.clearTimeout(refocusingTimeoutRef.current);
          }
          refocusingTimeoutRef.current = window.setTimeout(() => {
            refocusingRef.current = false;
            refocusingTimeoutRef.current = null;
          }, 800);
        });
      } catch (err) {
        console.warn('[pet-panel] panel-focus-search listener failed:', err);
      }
    })();
    return () => {
      void unlisten?.();
      void unrefocus?.();
      if (refocusingTimeoutRef.current != null) {
        window.clearTimeout(refocusingTimeoutRef.current);
        refocusingTimeoutRef.current = null;
      }
    };
  }, []);

  // ── Outside-click auto-hide (popover behavior, unpinned only) ──
  // When the panel is the key window and the user clicks another app /
  // the desktop, the panel loses focus → hide. Two guards:
  //   1. `panelFocusedRef` — only hide on a blur AFTER a real focus-gained.
  //      `pet_panel_show`'s `set_focus()` can emit a spurious blur
  //      mid-activation (the old "忽隐忽现" root cause); this ref means the
  //      transient show-time blur never triggers a hide.
  //   2. `isPinnedRef` — when the user pinned the panel, outside clicks
  //      keep it open (the whole point of the pin control).
  // Internal clicks never cost focus (the panel stays key), so interacting
  // with the search box / tabs / chat does NOT close the panel.
  //
  // ponytail: scope the focus/blur listener to the PANEL window only via
  // `listen(..., { target: { kind: 'Window', label: 'pet-panel' } })`. A
  // BARE `listen('tauri://focus'/'blur')` defaults to `target: { kind: 'Any' }`
  // and fires for EVERY window's focus/blur — so on Windows (where the panel
  // is a plain always-on-top window, unlike macOS's non-activating NSPanel)
  // `pet_panel_show`'s `set_focus()` transfers focus off the previously-
  // focused window → that window emits `tauri://blur` → the Any-target
  // handler hides the just-shown, unpinned panel (闪一下又自动关闭).
  // Window-scoping means only the PANEL's own focus/blur drives auto-hide;
  // other windows' focus churn can't reach in. macOS was unaffected only
  // because its non-activating NSPanel doesn't steal focus on `set_focus()`,
  // so no other window ever blurred. The label is hardcoded `'pet-panel'`
  // (this component mounts only in that window — same label already used
  // for `pet_set_topmost_level`/`pet_make_transparent` below). Not
  // `getCurrentWindow().onFocusChanged()` because a mount-time
  // `getCurrentWindow()` call desyncs the `vi.mock('@tauri-apps/api/window')`
  // cache in tests and lets the real module run — same reason every other
  // listener here uses the event API.
  useEffect(() => {
    if (!isTauri()) return;
    let unFocus: (() => void) | undefined;
    let unBlur: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const panelTarget = { target: { kind: 'Window' as const, label: 'pet-panel' } };
        unFocus = await listen('tauri://focus', () => {
          panelFocusedRef.current = true;
          // Do NOT clear refocusingRef here — focus-gained arrives BEFORE the
          // final spurious blur on the show path, so clearing it here would
          // re-expose that blur to the auto-hide → flash. Let the 800ms safety
          // timeout in the pet://panel-refocusing listener clear it instead.
          // The webview now has Win32 focus — re-run the search input .focus()
          // if panel-focus-search armed it (it ran before SetFocus landed, so
          // no caret showed). Now the caret can appear.
          if (pendingSearchFocusRef.current) {
            pendingSearchFocusRef.current = false;
            searchInputRef.current?.focus();
          }
        }, panelTarget);
        unBlur = await listen('tauri://blur', () => {
          // Ignore the spurious blur from Rust's set_focus() / SetFocus(child) —
          // see refocusingRef. Rust emits pet://panel-refocusing BEFORE
          // set_focus() (same webview loop, FIFO), so this is armed in time;
          // the 800ms timeout keeps it armed across the whole show-time churn
          // (focus-gained arrives mid-churn and must NOT clear it early).
          if (refocusingRef.current) {
            return;
          }
          if (panelFocusedRef.current && !isPinnedRef.current) {
            panelFocusedRef.current = false;
            void hidePanel();
          }
        }, panelTarget);
      } catch (err) {
        console.warn('[pet-panel] focus/blur listener failed:', err);
      }
    })();
    return () => {
      void unFocus?.();
      void unBlur?.();
    };
  }, [hidePanel]);

  // ── Cross-window settings sync ──
  // The panel window holds its own petStore instance; without this listener
  // it would never see writes from the main window (e.g. `addInboxItem` on
  // `pet://notify`, or the `recordRecentExtension` hook in
  // editorIoService.openFile) because those only update the main window's
  // store and broadcast via `pet://settings-updated`. Mirrors the listener
  // in PetBubbleApp / PetCornerApp — same channel, same `hydrateAllStores`
  // call. (The inbox list itself no longer lives here — it opens as the “Open
  // Inbox” command into the extension-tool popup — but the panel's own
  // petStore state, including `recentExtensionIds` for the 最近使用 chip row,
  // hydrates through this channel.)
  //
  // Request-response: the main window's startup broadcast (loadSettings)
  // can fire BEFORE this webview registers its listener — the same race
  // PetApp / InboxToolHost solve — so emit `pet://settings-request` after
  // registering; the main window's usePetHostBridge answers with the
  // current merged blob. Without it, a panel that mounted late would keep
  // default petStore state (panel position/size restore, recentExtensionIds)
  // until the next setter broadcast.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');
        unlisten = await listen<Record<string, unknown>>(
          'pet://settings-updated',
          (event) => {
            if (!event.payload) return;
            hydrateAllStores(event.payload);
            // Secondary windows hydrate from this broadcast (NOT loadSettings —
            // they lack the fs ACL to re-read ~/.folyn/storage). The persist()
            // closure no-ops until `hydrationDone` flips true; flip it now so
            // the panel's own setters (the 800ms position/size poll, etc.)
            // can persist + broadcast — without this their writes are
            // skipped and lost on restart. Safe to call repeatedly — idempotent.
            markSettingsHydrated();
          },
        );
        // Request the current snapshot (the startup broadcast may have been
        // missed — see the request-response note above).
        await emit('pet://settings-request', {});
      } catch (err) {
        console.warn('[pet-panel] settings-updated listener failed:', err);
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // ── Cross-window locale change sync ──
  // The main window's `localeStore.setLocale` emits `locale://changed` so
  // each secondary Tauri window (separate JS realm with its own i18next +
  // localeStore instance) can apply the new locale without a reload. The
  // panel's UI is locale-driven (tabs, search placeholder, chat labels), so
  // without this listener it would stay in the language loaded at launch.
  // Mirrors the `locale://changed` listener in PetApp.tsx.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const i18n = (await import('@/i18n')).default;
        const { useLocaleStore } = await import('@/store/localeStore');
        unlisten = await listen<{ locale: Locale }>(
          'locale://changed',
          (event) => {
            const lg = event.payload?.locale;
            if (!lg) return;
            void i18n.changeLanguage(lg);
            useLocaleStore.setState({ locale: lg });
          },
        );
      } catch (err) {
        console.warn('[pet-panel] locale-changed listener setup failed:', err);
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // ── Topmost level (visible over all always-on-top apps) ──
  // Tauri's `alwaysOnTop: true` config only sets the Floating NSWindow
  // level (5), which other always-on-top apps (VS Code, etc.) can cover.
  // Raise the panel to `kCGScreenSaverWindowLevelKey` (13) so it stays
  // visible everywhere. The level persists for the window's lifetime, so
  // calling once on mount is sufficient. Non-fatal if it fails.
  useEffect(() => {
    (async () => {
      if (!isTauri()) return;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('pet_set_topmost_level', { label: 'pet-panel' });
        // ponytail: make the panel WINDOW transparent (opaque=NO +
        // backgroundColor=clear + WKWebView drawsBackground=NO). The panel
        // webview persists across shows, so this runs once on mount. Without
        // this, `show()` can reset the frame to the last visible position
        // WHILE CSS opacity is still 0 — CSS opacity only masks the root
        // element's content, NOT the WKWebView's opaque white background,
        // so the user sees a white rect jump from old → new position (闪动).
        // With a transparent window + drawsBackground=NO, CSS opacity:0 means
        // "see desktop through the window" — no white flash, the CSS
        // opacity 0→1 + scale(0.98→1) transition takes over cleanly from
        // the stable final frame. Also gives the panel visible rounded
        // corners (CSS border-radius:10px now shows desktop at the corners
        // instead of white webview background). The root element's own
        // `background: var(--panel)` still provides the opaque panel body.
        try {
          await invoke('pet_make_transparent', { label: 'pet-panel' });
        } catch (err) {
          console.warn('[pet-panel] pet_make_transparent failed:', err);
        }
      } catch (err) {
        console.warn('[pet-panel] set_topmost_level failed:', err);
      }
    })();
  }, []);

  // ── fileTree mirror from main window ──
  // ponytail: the pet-panel window lacks vault-path fs ACL, so its own
  // `useVaultStore.refreshFileTree()` would fail and leave fileTree empty.
  // AiPanel's @-mention reads fileTree, so we mirror it from the main
  // window via the `pet://file-tree-updated` broadcast (emitted by
  // `startFileTreeBroadcast` in App.tsx on every fileTree change, debounced
  // ~300ms). Mirrors the `pet://settings-updated` listener pattern above.
  //
  // Request-response: the main window's initial emit fires at App.tsx mount
  // time, BEFORE this panel's listener registers (the panel opens on user
  // click, long after startup). If the vault is already loaded and stable,
  // no fileTree change fires to push it again — so we emit
  // `pet://file-tree-request` after registering, and the main window
  // re-emits the current snapshot on demand.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');
        unlisten = await listen<{ currentVault: unknown; fileTree: unknown }>(
          'pet://file-tree-updated',
          (event) => {
            const payload = event.payload;
            if (!payload) return;
            useVaultStore.setState({
              currentVault: payload.currentVault as never,
              fileTree: payload.fileTree as never,
            });
          },
        );
        // Request the current snapshot (the initial emit was missed).
        await emit('pet://file-tree-request', {});
      } catch (err) {
        console.warn('[pet-panel] file-tree-updated listener failed:', err);
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // ── External folders + MRU external files mirror from main window ──
  // The panel search's 「外部文件」 group (PRD 12-09-pet-search-external-files)
  // searches the Files panel's External section: pinned folder trees + MRU
  // external files. Those stores' `init()` reads `~/.folyn/storage/` and
  // builds trees via readDir — the main window owns that lifecycle (and its
  // registration points live in editorIoService, also main-window-only). So
  // this realm's store instances are write-only-via-mirror: the main window
  // broadcasts `pet://external-files-updated` (startExternalFilesBroadcast,
  // MainWindowChrome) and we `setState` into OUR instances — never calling
  // their init()/persist actions here (they would fight the main window's
  // persisted list). Mirrors the `pet://file-tree-updated` listener above.
  //
  // Request-response: the main window's initial emit fires at startup,
  // BEFORE this panel's listener registers — emit
  // `pet://external-files-request` after registering and the main window
  // re-emits the current snapshot.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');
        unlisten = await listen<ExternalFilesSnapshot>(
          'pet://external-files-updated',
          (event) => {
            const payload = event.payload;
            if (!payload) return;
            useExternalFolderStore.setState({ folders: payload.folders });
            useExternalFileStore.setState({ files: payload.files });
          },
        );
        // Request the current snapshot (the initial emit was missed).
        await emit('pet://external-files-request', {});
      } catch (err) {
        console.warn('[pet-panel] external-files-updated listener failed:', err);
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // ── Initial position/size restore ──
  // On mount, if a saved pos+size exists, restore it (clamped to the current
  // work area so a monitor change since the last session doesn't push the
  // panel off-screen). Otherwise fall back to `computePanelPosition` next to
  // the pet (first-ever open). The pet's left-click handler in PetApp.tsx
  // positions the panel before showing it on the *open* gesture, but the
  // panel frontend also restores on its own mount so a show-without-position
  // (e.g. dev reload) still lands sensibly.
  //
  // Order matters: SIZE is clamped first, then POSITION is clamped against
  // the clamped size. If position were clamped against the default 440×620
  // while the actual panel is larger, the bottom-right corner would slide
  // off-screen after a resize → close → reopen cycle.
  //
  // Version-gate: the saved size is only restored when its persisted
  // `petPanelSizeVersion` matches the current `PET_PANEL_SIZE_VERSION`
  // constant. A mismatch (e.g. the default size was bumped since the user
  // last opened the panel, or first-ever open with version 0) ignores the
  // saved size, applies the new default, and persists the new default +
  // version so subsequent opens are stable. Mirrors the open-gesture logic
  // in PetApp.tsx — kept in sync so a dev-reload mount path also migrates.
  //
  // Unit boundary: `petPanelX/Y` is saved in LOGICAL points (matches the
  // work-area math); `pet_panel_set_position` takes PHYSICAL px, so multiply
  // by `sf`. `probe.window_x/y` (first-open fallback) is physical — divide
  // by `sf` before passing to `computePanelPosition` (logical). Panel SIZE
  // is also stored/restored in LOGICAL points (mirrors the position link);
  // `pet_panel_set_size` takes PHYSICAL px, so multiply by `sf` here.
  //
  // Authority note: this mount-restore runs once when the webview loads, at
  // which point the panel window may still be HIDDEN (Tauri creates it
  // `visible: false`). On macOS, `set_size` / `set_position` on a hidden
  // NSPanel can be deferred by the window manager until the window is
  // ordered in, so this pre-show `set_size` is best-effort. The
  // authoritative size-set is the post-show re-assert in `PetApp.tsx`'s
  // `openOrTogglePetPanel` (it calls `pet_panel_set_size` again AFTER
  // `pet_panel_show`), which fires when the user clicks the pet to open the
  // panel. Don't add a `set_size` re-assert here — there's no `show()` call
  // in this mount path to follow.
  useEffect(() => {
    (async () => {
      if (!isTauri()) return;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const workArea = await invoke<PetWorkArea>('pet_get_work_area');
        // Pet screen's scale (pet position → logical) vs the PANEL window's
        // own scale (frame → physical) — see currentWindowScaleFactor.
        const screenSf = workArea.scale_factor || 1;
        const winSf = await currentWindowScaleFactor(screenSf);
        const {
          petPanelX,
          petPanelY,
          petPanelWidth,
          petPanelHeight,
          petPanelSizeVersion,
        } = usePetStore.getState();

        // 1. Restore the default or user-selected logical size. Only the
        // position is clamped to the current monitor; size stays unchanged.
        const savedMatchesVersion = petPanelSizeVersion === PET_PANEL_SIZE_VERSION;
        const resolvedSize = resolvePanelSize(
          { width: petPanelWidth, height: petPanelHeight },
          petPanelSizeVersion,
        );
        // Persist the resolved default or minimum-size correction.
        if (
          !savedMatchesVersion ||
          petPanelWidth !== resolvedSize.width ||
          petPanelHeight !== resolvedSize.height
        ) {
          setPetPanelSize(resolvedSize.width, resolvedSize.height);
        }
        if (!savedMatchesVersion) {
          usePetStore.getState().setPetPanelSizeVersion(PET_PANEL_SIZE_VERSION);
        }
        await invoke('pet_panel_set_size', {
          size: new Size(new PhysicalSize(
            Math.round(resolvedSize.width * winSf),
            Math.round(resolvedSize.height * winSf),
          )),
        });

        // 2. Clamp the saved POSITION against the resolved size (logical points).
        if (petPanelX >= 0 && petPanelY >= 0) {
          const pos = clampPanelPosition(
            { x: petPanelX, y: petPanelY },
            workArea,
            resolvedSize,
          );
          if (pos.x !== petPanelX || pos.y !== petPanelY) {
            setPetPanelPosition(pos.x, pos.y);
          }
          await invoke('pet_panel_set_position', {
            position: new Position(new PhysicalPosition(
              Math.round(pos.x * winSf),
              Math.round(pos.y * winSf),
            )),
          });
        } else {
          // First-ever open: position next to the pet (probe gives pet pos
          // in PHYSICAL px — divide by `sf` to get logical for the math).
          // Pass the resolved size (which equals the defaults here, since
          // first-ever open has no saved size) so `computePanelPosition`
          // attaches the panel's actual corner to the pet icon.
          const probe = await invoke<PetCursorProbeResult>('pet_cursor_probe');
          // Read the current pet size so the panel anchor tracks the actual
          // mascot bounds (a small/ large pet shifts where the panel's corner
          // attaches). The pet window keeps its own store instance in sync
          // via the `pet://size-changed` listener in PetApp.
          const petSize = usePetStore.getState().petSize;
          const pos = computePanelPosition(
            { x: probe.window_x / screenSf, y: probe.window_y / screenSf },
            workArea,
            resolvedSize,
            petSize,
          );
          await invoke('pet_panel_set_position', {
            position: new Position(new PhysicalPosition(
              Math.round(pos.x * winSf),
              Math.round(pos.y * winSf),
            )),
          });
          setPetPanelPosition(pos.x, pos.y);
        }
      } catch (err) {
        console.warn('[pet-panel] restore pos/size failed:', err);
      }
    })();
  }, [setPetPanelPosition, setPetPanelSize]);

  // ── Position + size persistence poll ──
  // Native drag and OS edge-resize don't deliver reliable JS pointerup, so
  // poll the window's outer position + size every ~800ms (mirrors the pet
  // window's persist pattern) and persist when either changes. Uses the
  // custom Rust `pet_panel_get_*` commands so no extra ACL permission is
  // needed (custom invoke commands bypass the ACL).
  //
  // Unit boundary: `pet_panel_get_position` returns PHYSICAL px; the saved
  // `petPanelX/Y` is stored in LOGICAL points (matches the work-area math at
  // restore), so divide by the panel's CURRENT scale on every poll. The
  // shortcut can move the panel between different-DPI displays. Never cache
  // this scale: doing so records an OS scale change as a user resize.
  // Hidden-window geometry is not a user size choice and is not persisted.
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let lastX = -1;
    let lastY = -1;
    let lastW = -1;
    let lastH = -1;

    const persist = async () => {
      if (cancelled) return;
      // While maximized the window frame is the OS-zoomed rect — persisting
      // it would clobber the saved default size on the next open. Skip until
      // the window is back to its normal frame.
      if (isMaximizedRef.current) return;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        if (!(await invoke<boolean>('pet_panel_is_visible'))) return;
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const panel = getCurrentWindow();
        const sf = await panel.scaleFactor();
        const pos = await invoke<{ x: number; y: number }>('pet_panel_get_position');
        const size = await invoke<PetPanelSizePayload>('pet_panel_get_size');
        if (cancelled || await panel.scaleFactor() !== sf) return;
        const x = Math.round(pos.x / sf);
        const y = Math.round(pos.y / sf);
        const w = Math.round(size.width / sf);
        const h = Math.round(size.height / sf);
        if (x !== lastX || y !== lastY) {
          lastX = x;
          lastY = y;
          usePetStore.getState().setPetPanelPosition(x, y);
        }
        if (w !== lastW || h !== lastH) {
          lastW = w;
          lastH = h;
          usePetStore.getState().setPetPanelSize(w, h);
          // Keep the persisted version in sync with the persisted size so
          // the open gesture / mount-restore respect the user-resized size
          // on next open. Without this, a user resize after a default-bump
          // migration would still be ignored next open (version mismatch).
          usePetStore.getState().setPetPanelSizeVersion(PET_PANEL_SIZE_VERSION);
        }
      } catch {
        // Non-fatal; try again next tick.
      }
    };

    const id = window.setInterval(persist, PANEL_PERSIST_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  // ── Drag handle ──
  // Left-button pointerdown on the header starts a native window drag via
  // `getCurrentWindow().startDragging()`. The close button stops propagation
  // so clicking it never triggers a drag. `core:window:allow-start-dragging`
  // is granted in `capabilities/pet-panel.json`. The `e.button == null`
  // short-circuit lets environments that don't surface a `button` property
  // (e.g. jsdom tests) still exercise the handler; real pointer events always
  // carry `button` so production semantics (left-button only) are unchanged.
  const headerPointerDown = useCallback(async (e: React.PointerEvent) => {
    if (e.button != null && e.button !== 0) return;
    if (!isTauri()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().startDragging();
    } catch (err) {
      console.warn('[pet-panel] startDragging failed:', err);
    }
  }, []);

  const suppressDrag = useCallback((e: React.PointerEvent) => {
    // Prevent the header drag handler from firing on interactive children
    // (close button, tabs). Same stopPropagation for both.
    e.stopPropagation();
  }, []);

  return (
    <div className={`pet-panel-root${isVisible ? ' is-visible' : ''}`}>
      <header
        className="pet-panel-header"
        onPointerDown={headerPointerDown}
        role="banner"
      >
        {/* Title bar — the panel's drag region and host of the top-right
            window controls. Bubbles pointerdown to the header's
            `headerPointerDown` → `getCurrentWindow().startDragging()`;
            the controls row inside calls `suppressDrag` so the buttons never
            start a drag. Mirrors a normal OS window/popup title bar. */}
        <div className="pet-panel-titlebar">
          <div className="pet-panel-window-controls" onPointerDown={suppressDrag}>
            <button
              type="button"
              className={`pet-panel-ctrl${isPinned ? ' is-active' : ''}`}
              aria-label={isPinned ? t('pet:window.unpin') : t('pet:window.pin')}
              title={isPinned ? t('pet:window.unpin') : t('pet:window.pin')}
              aria-pressed={isPinned}
              onClick={() => togglePin()}
            >
              {isPinned ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
            <button
              type="button"
              className="pet-panel-ctrl"
              aria-label={isMaximized ? t('pet:window.restore') : t('pet:window.fullscreen')}
              title={isMaximized ? t('pet:window.restore') : t('pet:window.fullscreen')}
              onClick={() => void toggleFullscreen()}
            >
              {isMaximized ? <Copy size={13} /> : <Square size={13} />}
            </button>
            <button
              type="button"
              className="pet-panel-ctrl pet-panel-ctrl-close"
              aria-label={t('pet:window.close')}
              title={t('pet:window.close')}
              onClick={() => void hidePanel()}
            >
              <X size={14} />
            </button>
          </div>
        </div>
        {/* Search area (search row + focus-gated 最近使用 recents row) below
            the title bar — filters files / commands / extensions. The area
            wrapper scopes focus tracking: onFocus/onBlur bubble from the
            input AND the recents chips (focusin/focusout), so the row stays
            up while the user clicks a chip; the relatedTarget containment
            check hides it only when focus leaves the area entirely (e.g.
            into the chat input — the user's “光标在聊天框中聚焦时不显示”
            rule). */}
        <div
          className="pet-panel-search-area"
          onFocus={() => setSearchFocused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setSearchFocused(false);
            }
          }}
        >
          <div className="pet-panel-search-row" onPointerDown={suppressDrag}>
            <div className="pet-panel-search-field">
              <input
                className="pet-panel-search-input"
                type="text"
                placeholder={t('pet:search.placeholder')}
                value={searchQuery}
                ref={searchInputRef}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    return;
                  }
                  // While an IME composition is committing, Enter belongs to
                  // the input method, not to result selection.
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    searchResultsRef.current?.moveNext();
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    searchResultsRef.current?.movePrev();
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    searchResultsRef.current?.activate();
                  } else if (pathMode && e.key === 'Tab') {
                    // Path mode: Tab completes the selected directory segment
                    // into the query (non-path mode keeps Tab's focus-move).
                    e.preventDefault();
                    searchResultsRef.current?.completeSelection?.();
                  } else if (pathMode && e.key === 'ArrowRight') {
                    // Same completion, but only when the caret sits at the end
                    // — mid-string ArrowRight keeps its caret-move meaning.
                    const el = e.currentTarget;
                    const atEnd =
                      el.selectionStart === el.value.length &&
                      el.selectionEnd === el.value.length;
                    if (atEnd) {
                      e.preventDefault();
                      searchResultsRef.current?.completeSelection?.();
                    }
                  }
                }}
                aria-label={t('pet:search.placeholder')}
              />
            </div>
          </div>
          {isSearchFocused && <PetSearchRecents onPointerDown={suppressDrag} />}
        </div>
      </header>
      <main className="pet-panel-body">
        {pathMode ? (
          <PetPathSearchResults
            ref={searchResultsRef}
            query={searchQuery}
            resolution={resolution}
            completions={completions}
            onDone={handleSearchDone}
            onQueryChange={setSearchQuery}
          />
        ) : searchQuery.trim() !== '' ? (
          <PetPanelSearchResults
            ref={searchResultsRef}
            query={searchQuery}
            onDone={handleSearchDone}
          />
        ) : (
          <AiPanel embedded />
        )}
      </main>
    </div>
  );
}

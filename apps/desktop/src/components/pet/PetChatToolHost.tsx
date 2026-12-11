/**
 * PetChatToolHost — realm wiring for the built-in AI chat popup
 * (PRD 12-11-pet-chat-tool-popup).
 *
 * Mounted by ExtensionToolApp inside the `extension-tool-panel` window when the
 * tool payload is `builtin:ai-chat` (opened by the pinned 已固定 tile in the
 * pet-panel launcher, or by a notification bubble targeting a pet-chat
 * session). The popup reuses the full extension-tool window machinery (drag /
 * pin / maximize / close / Esc / blur auto-hide — all owned by
 * ExtensionToolApp's shared chrome) and renders React content (the embedded
 * `AiPanel`) instead of the sandboxed extension iframe. Same shape as
 * TranslationToolHost / InboxToolHost.
 *
 * The window is a separate JS realm, so every store instance here starts empty
 * and must be mirrored from the main window:
 *  - `useTheme` — owned by the shell (ExtensionToolApp), not here;
 *  - `useDisableAutoCapitalize` — the chat textarea needs it (the main
 *    window's observer never crosses realms);
 *  - `installExternalLinkInterceptor` — links in AI markdown output must open
 *    externally instead of hijacking the popup webview;
 *  - `pet://file-tree-updated` + request — AiPanel's @-mention picker reads
 *    `vaultStore.fileTree` (this realm lacks the vault-path fs ACL);
 *  - `pet://providers-updated` + request — the model selector reads
 *    `aiConfigStore.providerSettings` / `customerProviders` +
 *    `modelRegistryStore.modelsByProvider` from ~/.folyn/providers/ (loaded by
 *    the main window). Without it the popup shows "configure a model" and the
 *    input stays disabled;
 *  - `pet://settings-updated` + request + `markSettingsHydrated()` — hydrates
 *    this realm's stores from the main window's blob and flips the persist gate
 *    so this popup's own setters (chat prefs, panel geometry mirrors) can
 *    persist;
 *  - `startPetChatMirror()` — pet-chat sessions live under ~/.folyn/pet-chat/
 *    and the MAIN window is their single source of truth; this realm mirrors
 *    them and forwards its mutations back, so sessions persist across restart;
 *  - `locale://changed` — apply a locale switch without a reload.
 *
 * Every effect below is copied from PetPanelApp's proven wiring (it hosted the
 * chat before it became a tool) with the `disposed` unmount guard those
 * popup hosts need: unlike the panel, this host UNMOUNTS whenever the tool
 * payload switches to another tool, and an awaited `listen()` that resolves
 * after that would otherwise leak.
 */

import { useEffect } from 'react';
import { isTauri } from '@/utils/platform';
import { hydrateAllStores, markSettingsHydrated } from '@/store/settingsPersistence';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useModelRegistryStore } from '@/store/modelRegistryStore';
import { useVaultStore } from '@/store/vaultStore';
import { startPetChatMirror } from '@/store/petChatSessions';
import { useDisableAutoCapitalize } from '@/hooks/useDisableAutoCapitalize';
import { installExternalLinkInterceptor } from '@/services/externalLinks';
import { AiPanel } from '@/components/ai/AiPanel';
import type { Locale } from '@/i18n';
import type {
  CustomProviderDef,
  ProviderSettings,
} from '@/services/providers/providerConfigStorage';
import type { Model } from '@/services/modelRegistry/types';

export function PetChatToolHost() {
  // NOTE: `useTheme()` is NOT called here — ExtensionToolApp (the shell of
  // this window) owns `data-theme` / code-highlight CSS for both the builtin
  // and iframe branches (PRD 12-11 R12). A second call would inject a second
  // code-theme `<style>` for the same document.

  // The popup is a separate Tauri window (separate JS realm) — the main
  // window's global auto-capitalize-off observer never reaches this realm, so
  // the chat input needs its own.
  useDisableAutoCapitalize();

  // External links in AI markdown output belong to the OS browser, not this
  // popup webview. The main window's interceptor does not cross realms.
  useEffect(() => installExternalLinkInterceptor(), []);

  // ── Provider config sync ──
  // The model selector reads provider settings + discovered models, which the
  // MAIN window loads from ~/.folyn/providers/ and broadcasts on
  // `pet://providers-updated` (startProvidersBroadcast in App.tsx). Without
  // this the popup would show "configure a model" even though providers are
  // configured, and `useEnabledPairs().hasAny` stays false → the chat textarea
  // is disabled.
  //
  // Request-response: the main window's initial emit fires at App.tsx mount
  // time, BEFORE this popup mounts (it opens on user action, long after
  // startup), so emit `pet://providers-request` after registering and the main
  // window re-emits the current snapshot.
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');
        const un = await listen<{
          providerSettings?: Record<string, ProviderSettings>;
          customerProviders?: Record<string, CustomProviderDef>;
          modelsByProvider?: Record<string, Model[]>;
          extensionPair?: { provider: string; model: string } | null;
        }>('pet://providers-updated', (event) => {
          const p = event.payload ?? {};
          if (p.providerSettings) {
            useAiConfigStore.setState({ providerSettings: p.providerSettings });
          }
          if (p.customerProviders) {
            useAiConfigStore.setState({ customerProviders: p.customerProviders });
          }
          if (p.modelsByProvider) {
            useModelRegistryStore.setState({ modelsByProvider: p.modelsByProvider });
          }
          if (p.extensionPair !== undefined) {
            useAiConfigStore.setState({ extensionPair: p.extensionPair });
          }
        });
        if (disposed) un();
        else unlisten = un;
        if (!disposed) await emit('pet://providers-request', {});
      } catch (err) {
        console.warn('[ai-chat-tool] providers-updated listener failed:', err);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // ── fileTree mirror from the main window ──
  // AiPanel's @-mention picker reads `vaultStore.fileTree`; this realm lacks
  // the vault-path fs ACL, so the main window broadcasts the tree
  // (`pet://file-tree-updated`, emitted by `startFileTreeBroadcast`). The
  // initial emit predates this popup's mount → request a snapshot on mount.
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');
        const un = await listen<{ currentVault: unknown; fileTree: unknown }>(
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
        if (disposed) un();
        else unlisten = un;
        if (!disposed) await emit('pet://file-tree-request', {});
      } catch (err) {
        console.warn('[ai-chat-tool] file-tree-updated listener failed:', err);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // ── Pet chat session sync (popup ↔ main window) ──
  // Pet-chat sessions live under ~/.folyn/pet-chat/ and the MAIN window is
  // their single source of truth. This realm mirrors them and forwards its
  // local mutations back, so a conversation started here survives restart
  // WITHOUT leaking into the main AI panel's sessions.
  useEffect(() => {
    const stop = startPetChatMirror();
    return () => stop();
  }, []);

  // ── Cross-window settings hydration ──
  // The popup holds its own store instances; without this listener it would
  // never see writes from the main window (those only update the main window's
  // stores and broadcast via `pet://settings-updated`). Hydrating here (NOT
  // loadSettings — re-reading the storage files directly would race the main
  // window's writes) keeps concurrent edits coherent, and
  // `markSettingsHydrated()` flips the persist gate so this realm's own
  // setters run persist() instead of being skipped.
  useEffect(() => {
    if (!isTauri()) return;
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
        if (!disposed) await emit('pet://settings-request', {});
      } catch (err) {
        console.warn('[ai-chat-tool] settings-updated listener failed:', err);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // ── Cross-window locale change sync ──
  // The main window's `localeStore.setLocale` emits `locale://changed` so each
  // secondary window (own i18next + localeStore instance) can apply the new
  // locale without a reload. Chat labels are locale-driven.
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const i18n = (await import('@/i18n')).default;
        const { useLocaleStore } = await import('@/store/localeStore');
        const un = await listen<{ locale: Locale }>(
          'locale://changed',
          (event) => {
            const lg = event.payload?.locale;
            if (!lg) return;
            void i18n.changeLanguage(lg);
            useLocaleStore.setState({ locale: lg });
          },
        );
        if (disposed) un();
        else unlisten = un;
      } catch (err) {
        console.warn('[ai-chat-tool] locale-changed listener setup failed:', err);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // `embedded` adapts AiPanel's chrome for a popup realm (full-width, no
  // main-window panel border) — the same prop the pet panel used when it
  // hosted the chat inline.
  return <AiPanel embedded />;
}

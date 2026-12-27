/**
 * Cross-realm provider-config mirror for secondary Tauri windows.
 *
 * Provider config lives in `~/.folyn/providers/` and is loaded by the MAIN
 * window (`aiConfigStore.loadFromDisk`). A secondary window (pet panel,
 * `extension-tool-panel`, detached tools) is a separate JS realm with its own
 * store instances, and its `aiConfigStore.providerSettings` /
 * `customerProviders` start EMPTY — `hydrateAllStores` cannot fill them
 * because those keys belong to no persisted settings slice.
 *
 * Everything that enumerates models reads those stores: the `PairSelector`,
 * and the host `ai.pairs()` capability that trusted extensions call. Without a
 * mirror they see "no models configured" while the main window works.
 *
 * The main window broadcasts the snapshot on `pet://providers-updated`
 * (`startProvidersBroadcast`, started from `MainWindowChrome`). This module
 * owns the receiving side, registered ONCE per realm:
 *
 *  - {@link installProviderMirror} — subscribe + apply snapshots. Called by
 *    `useProviderMirror` (a component) and implicitly by
 *    {@link ensureProviderConfig} (a capability call).
 *  - {@link requestProviderSnapshot} — emit `pet://providers-request` and
 *    resolve once a snapshot lands. Covers the mount-after-push gap: the
 *    main window's startup broadcast fires before a popup webview exists, and
 *    if the config is already stable no store change pushes it again.
 *  - {@link ensureProviderConfig} — the awaitable gate `ai.pairs()` uses so a
 *    page that queries models before the mirror arrives still gets the real
 *    list instead of a spurious "unconfigured" answer.
 *
 * Stores are write-only-via-mirror: this module never calls `loadFromDisk()`
 * — re-reading `~/.folyn/providers/` from a secondary realm would race the
 * main window's writes.
 */

import { useAiConfigStore } from '@/store/aiConfigStore';
import { useModelRegistryStore } from '@/store/modelRegistryStore';
import type {
  CustomProviderDef,
  ProviderSettings,
} from '@/services/providers/providerConfigStorage';
import type { Model } from '@/services/modelRegistry/types';

/** `pet://providers-updated` payload (mirrors `startProvidersBroadcast`). */
export interface ProviderSnapshot {
  providerSettings?: Record<string, ProviderSettings>;
  customerProviders?: Record<string, CustomProviderDef>;
  modelsByProvider?: Record<string, Model[]>;
  extensionPair?: { provider: string; model: string } | null;
}

/** How long `ai.pairs()` waits for a snapshot before answering from whatever
 *  the realm already has. Kept short: the main window replies on the same
 *  event loop tick once its listener is up. */
const SNAPSHOT_WAIT_MS = 1200;

/** Bumped on every applied snapshot, so a request can tell whether the reply
 *  landed while its `emit` was still awaiting. */
let snapshotSeq = 0;
/** True once ANY snapshot landed — it is authoritative even when it carries
 *  zero providers (the user simply has none configured), so callers must not
 *  keep asking. */
let snapshotReceived = false;
/** Pending `requestProviderSnapshot` waiters — each is settled once. */
const waiters = new Set<(arrived: boolean) => void>();
let installed: Promise<void> | null = null;

function applySnapshot(p: ProviderSnapshot): void {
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
  snapshotReceived = true;
  snapshotSeq += 1;
  for (const settle of [...waiters]) settle(true);
}

/**
 * Register the `pet://providers-updated` listener once for this realm.
 * Idempotent — repeated calls share the same registration, so a component
 * mount and a capability call cannot double-apply snapshots.
 */
export function installProviderMirror(): Promise<void> {
  if (installed) return installed;
  installed = (async () => {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      await listen<ProviderSnapshot>('pet://providers-updated', (event) => {
        applySnapshot(event.payload ?? {});
      });
    } catch (err) {
      // Non-Tauri (tests) or a failed listen: leave `installed` resolved so a
      // retry from every caller does not spin. Capability calls then fall
      // through to whatever this realm already holds.
      console.warn('[provider-mirror] providers-updated listener failed:', err);
    }
  })();
  return installed;
}

/** Resolve on the next applied snapshot, or after `timeoutMs`. */
function waitForSnapshot(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (arrived: boolean) => {
      if (!waiters.delete(settle)) return;
      if (timer) clearTimeout(timer);
      resolve(arrived);
    };
    timer = setTimeout(() => settle(false), timeoutMs);
    waiters.add(settle);
  });
}

/**
 * Ask the main window for its current provider snapshot and wait briefly for
 * it. Returns true when a snapshot arrived.
 */
export async function requestProviderSnapshot(
  timeoutMs = SNAPSHOT_WAIT_MS,
): Promise<boolean> {
  await installProviderMirror();
  // Register the waiter BEFORE emitting: the reply can land while the emit
  // below is still awaiting, and a waiter created afterwards would miss it.
  const start = snapshotSeq;
  const arrival = waitForSnapshot(timeoutMs);
  try {
    const { emit } = await import('@tauri-apps/api/event');
    await emit('pet://providers-request', {});
  } catch {
    // No Tauri event bridge — fall through with whatever we have.
    return false;
  }
  return snapshotSeq !== start ? true : arrival;
}

/** Test-only: drop the registration + snapshot state so each test starts a
 *  fresh realm (the production realm never unregisters). */
export function __resetProviderSnapshotForTesting(): void {
  snapshotReceived = false;
  snapshotSeq = 0;
  installed = null;
  // Abandon pending waits (they resolve false) so a test torn down
  // mid-request leaves no hanging timer or unresolved promise behind.
  for (const settle of [...waiters]) settle(false);
  waiters.clear();
}

/** True when this realm has provider config to enumerate models from. */
function hasProviderConfig(): boolean {
  const { providerSettings } = useAiConfigStore.getState();
  return Object.keys(providerSettings).length > 0;
}

/**
 * Awaitable gate for callers that enumerate models (host `ai.pairs()`).
 *
 * A no-op in the main window and in a secondary realm that already received
 * the mirror; otherwise asks the main window and waits for the reply. Never
 * throws — a timeout leaves the caller to report the (possibly empty) list it
 * already has.
 */
export async function ensureProviderConfig(): Promise<void> {
  // No mirror mounted in this realm → this is the main window (it loads
  // provider config itself) or a realm that never opted in. Waiting there
  // would stall every `ai.pairs()` for the timeout when the user genuinely
  // has no providers, so answer from the store immediately.
  if (installed === null) return;
  // Already mirrored (even an empty snapshot is authoritative) — nothing to
  // wait for.
  if (snapshotReceived || hasProviderConfig()) return;
  await requestProviderSnapshot();
}

import { create } from 'zustand';
import { registerPersistSlice } from './settingsPersistence';
import {
  PET_SIZE_VERSION,
  PET_SIZE_DEFAULT,
  PET_SIZE_TO_PX,
  type PetSize,
  type Placement,
} from '@/components/pet/petPosition';
import type { BubbleTemplate } from '@/components/pet/bubbleTemplate';
import type { PetBubblePayload } from '@/components/pet/PetBubbleApp';

/** A received notification snapshot persisted to the inbox tab. `payload`
 *  is the original `PetBubblePayload` so the inbox row can render the same
 *  title/text/kind and re-fire the same jump on click. */
export interface InboxItem {
  id: string;
  receivedAt: number;
  payload: PetBubblePayload;
}

/** Cap on persisted inbox items. Older entries are dropped on add. Prevents
 *  unbounded growth from a chatty source. */
export const INBOX_MAX_ITEMS = 100;

/** Cap on the recent-extensions list (the pet-panel launcher's 最近使用 tile
 *  grid). Only the first `PET_PANEL_TILE_COLUMNS` (7) are rendered — the
 *  grid is one row — so this only bounds the persisted MRU itself. */
export const RECENT_EXTENSIONS_MAX = 8;

/** Cap on the pinned-extensions list (the pet-panel launcher's 已固定 tile
 *  grid). Unlike the MRU, this cap IS the render limit: the 已固定 section is
 *  exactly ONE 7-column row, so an 8th pin would have nowhere to go. Pinning
 *  past the cap is a no-op; UNpinning is always allowed. */
export const PINNED_EXTENSIONS_MAX = 7;

// ponytail: PET_SIZE_VERSION / PET_SIZE_DEFAULT / PET_SIZE_TO_PX / PetSize are
// owned by petPosition.ts (the pure-math module). petStore imports them — this
// matches the legacy settingsStore which also imported them from petPosition.

export type PetIconSource = 'builtin' | 'custom';
/** Global notification routing (PRD pet-popover-corner). `'bubble'` routes to
 *  the in-app pet-bubble Popover card; `'corner'` routes to the new in-app
 *  corner toast (replaces the old `'system'` OS-native path — see Decision
 *  Log D1 in `.trellis/tasks/07-24-pet-popover-corner/prd.md`); `'off'` drops
 *  the notification entirely. */
export type NotificationForm = 'bubble' | 'corner' | 'off';
/** Screen corner for the corner toast stack (PRD pet-popover-corner). */
export type CornerPlacement = 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
/** Corner toast TTL. `number` = milliseconds; `'never'` = sticky until
 *  user-dismissed (PRD pet-popover-corner). */
export type CornerTtlMs = number | 'never';
/** Pet window opacity level (percent). Mirrors the Rust `set_pet_opacity`
 *  command + `PET_CTX_MENU_OPACITY_*` menu ids. `'100'` = fully opaque. */
export type PetOpacity = '25' | '50' | '75' | '100';

// Re-export so consumers can import pet-size constants from the store if they
// already hold a store import — but the canonical site remains petPosition.ts.
export { PET_SIZE_VERSION, PET_SIZE_DEFAULT, PET_SIZE_TO_PX, type PetSize, type Placement };

export const PERSIST_KEYS_PET = [
  'petPositionX',
  'petPositionY',
  'petPanelX',
  'petPanelY',
  'petPanelWidth',
  'petPosVersion',
  'petIconSource',
  'petIconPath',
  'petIcons',
  'petSizeVersion',
  'petSize',
  'petOpacity',
  'petClickThrough',
  'notificationForm',
  'cornerPlacement',
  'cornerTtlMs',
  'bubbleUserTemplates',
  'bubbleActiveTemplateId',
  'bubbleAppWhitelist',
  'inboxItems',
  'recentExtensionIds',
  'pinnedExtensionIds',
] as const;

export interface PetState {
  petModeEnabled: boolean;
  petPositionX: number;
  petPositionY: number;
  petPanelX: number;
  petPanelY: number;
  /** Saved panel width (logical points), `-1` = unset. The ONLY user-variable
   *  panel dimension: the height is always `PET_PANEL_COMPACT_HEIGHT` (the
   *  panel has a single body state — chat opens the `extension-tool-panel`
   *  popup instead). Written by the panel's persist poll. */
  petPanelWidth: number;
  petPosVersion: number;
  petIconSource: PetIconSource;
  petIconPath: string;
  /** All saved custom icon paths. `petIconPath` is the active selection
   *  from this list (or '' when source is `'builtin'`). */
  petIcons: string[];
  petSizeVersion: number;
  petSize: PetSize;
  petOpacity: PetOpacity;
  petClickThrough: boolean;
  notificationForm: NotificationForm;
  /** Screen corner the corner-toast stack attaches to (PRD
   *  pet-popover-corner). Default `'bottomRight'` (matches Windows). */
  cornerPlacement: CornerPlacement;
  /** Corner-toast TTL in ms, or `'never'` for sticky. Default 10000. */
  cornerTtlMs: CornerTtlMs;
  /** User-uploaded bubble templates. Built-ins (`BUILT_IN_TEMPLATES`) are
   *  injected from code at runtime, not persisted, so upgrades replace them
   *  without a migration. Runtime list = built-ins + these. */
  bubbleUserTemplates: BubbleTemplate[];
  /** Active template id. Resolves against built-ins + user templates. */
  bubbleActiveTemplateId: string;
  /** Whitelist of macOS app names approved for `launch.type = "app"`. */
  bubbleAppWhitelist: string[];
  /** Persisted received-notification snapshots for the Inbox popup. Capped to
   *  INBOX_MAX_ITEMS; newest first. */
  inboxItems: InboxItem[];
  /** Recently used EXTENSION ids (deduped, newest first) for the
   *  pet-panel launcher's 最近使用 tile grid (PRD 12-11-pet-panel-utools-look,
   *  superseding the 09-19 search chip row).
   *  Recorded whenever an extension tool window / builtin popup is opened
   *  (`toolWindowStore.open`, petHostRouter's builtin:translation branch, the
   *  `action.open-inbox` command) — every open path, main-window realm, and
   *  the petStore slice syncs the list to the panel realm via the
   *  `pet://settings-updated` broadcast. Capped to RECENT_EXTENSIONS_MAX.
   *
   *  Key intentionally RENAMED from `recentExtensions` when the list's
   *  semantics changed from file extensions ('md', 'png') to extension IDS
   *  — the old persisted key held file extensions that would otherwise
   *  hydrate as bogus "extensions". Hydrate only picks PERSIST_KEYS_PET
   *  keys, so the old key is ignored on load and dropped from pet.json on
   *  the next persist (no migration). */
  recentExtensionIds: string[];
  /** Pinned EXTENSION ids for the pet-panel launcher's 已固定 section (PRD
   *  12-11-pet-panel-pinned-extensions). Fixed-order list — the append order
   *  IS the display order (newest last, uTools-style), NOT an MRU: a pinned
   *  tool must not move when it is opened. Capped to `PINNED_EXTENSIONS_MAX`
   *  (one grid row); unpinning is always allowed.
   *
   *  A pinned id may resolve to nothing (uninstalled / disabled / unknown).
   *  Those are filtered at RENDER time only — the id stays in the list, so
   *  reinstalling / re-enabling the extension puts it back in its original
   *  slot instead of silently dropping the pin.
   *
   *  Defaults to `['builtin:ai-chat']`: AI chat is an ordinary builtin tool
   *  (it opens the `extension-tool-panel` popup), so the launcher ships with
   *  it already pinned. `hydrate` only overrides the field when the blob
   *  ACTUALLY carries the key, so (a) an existing user whose blob predates
   *  this default keeps it, and (b) a user who unpinned it persists `[]` and
   *  is never given it back. */
  pinnedExtensionIds: string[];

  setPetModeEnabled: (enabled: boolean) => void;
  setPetPosition: (x: number, y: number) => void;
  setPetPanelPosition: (x: number, y: number) => void;
  setPetPanelWidth: (width: number) => void;
  setPetIcon: (source: PetIconSource, path?: string) => void;
  addPetIcon: (path: string) => void;
  removePetIcon: (path: string) => void;
  resetPetIcons: () => void;
  setPetSize: (size: PetSize) => void;
  setPetOpacity: (opacity: PetOpacity) => void;
  setPetClickThrough: (enabled: boolean) => void;
  setNotificationForm: (form: NotificationForm) => void;
  setCornerPlacement: (placement: CornerPlacement) => void;
  setCornerTtlMs: (ttl: CornerTtlMs) => void;
  addBubbleUserTemplate: (template: BubbleTemplate) => void;
  removeBubbleUserTemplate: (id: string) => void;
  setBubbleActiveTemplateId: (id: string) => void;
  addBubbleAppToWhitelist: (app: string) => void;
  removeBubbleAppFromWhitelist: (app: string) => void;
  addInboxItem: (payload: PetBubblePayload) => void;
  removeInboxItem: (id: string) => void;
  clearInbox: () => void;
  /** Record an extension open in the MRU list. `id` = extension id (e.g.
   *  'builtin:translation', 'carousel'). */
  recordRecentExtension: (id: string) => void;
  /** Pin an extension, or unpin it when it is already pinned (uTools-style
   *  toggle driven by the tile's hover pin). Empty id is a no-op; pinning at
   *  `PINNED_EXTENSIONS_MAX` is a no-op (see the constant). */
  togglePinnedExtension: (id: string) => void;

  /** Load this store's slice from the persisted `settings:all` blob. */
  hydrate: (blob: Record<string, unknown>) => void;
}

function isPetIconSource(v: unknown): v is PetIconSource {
  return v === 'builtin' || v === 'custom';
}

function isPetSize(v: unknown): v is PetSize {
  return v === '50' || v === '75' || v === '100' || v === '125' || v === '150';
}

function isPetOpacity(v: unknown): v is PetOpacity {
  return v === '25' || v === '50' || v === '75' || v === '100';
}

function isNotificationForm(v: unknown): v is NotificationForm {
  return v === 'bubble' || v === 'corner' || v === 'off';
}

function isCornerPlacement(v: unknown): v is CornerPlacement {
  return v === 'topLeft' || v === 'topRight' || v === 'bottomLeft' || v === 'bottomRight';
}

function isCornerTtlMs(v: unknown): v is CornerTtlMs {
  return v === 'never' || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
}

/** Coerce a persisted extension-id list: keep strings only, trim, drop empty
 *  entries, dedupe (first occurrence wins — preserves the stored order) and
 *  cap. Order is meaningful for both lists (MRU / pin order), so dedupe never
 *  sorts. */
function coerceExtensionIdList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

export const usePetStore = create<PetState>((set, get) => ({
  petModeEnabled: true,
  petPositionX: -1,
  petPositionY: -1,
  petPanelX: -1,
  petPanelY: -1,
  petPanelWidth: -1,
  petPosVersion: 1,
  petIconSource: 'builtin',
  petIconPath: '',
  petIcons: [],
  petSizeVersion: 0,
  petSize: PET_SIZE_DEFAULT,
  petOpacity: '100',
  petClickThrough: false,
  notificationForm: 'bubble',
  cornerPlacement: 'bottomRight',
  cornerTtlMs: 10000,
  bubbleUserTemplates: [],
  bubbleActiveTemplateId: 'default',
  bubbleAppWhitelist: [],
  inboxItems: [],
  recentExtensionIds: [],
  // Default pinned tile: AI chat, the builtin tool popup (PRD 12-11). Kept as
  // a literal (not a derive-from-`BUILTIN_TOOL_FALLBACKS` helper) so the
  // default is visible where the state lives.
  pinnedExtensionIds: ['builtin:ai-chat'],

  setPetModeEnabled: (enabled) => { set({ petModeEnabled: enabled }); persist(); },

  setPetPosition: (x, y) => { set({ petPositionX: x, petPositionY: y }); persist(); },

  setPetPanelPosition: (x, y) => { set({ petPanelX: x, petPanelY: y }); persist(); },

  setPetPanelWidth: (width) => { set({ petPanelWidth: width }); persist(); },

  setPetIcon: (source, path) => {
    // When switching to `'builtin'`, clear the path (no file to track). When
    // switching to `'custom'`, the caller must pass the absolute path; if
    // omitted, keep the existing path (defensive — the upload flow always
    // passes the new path, but a stale `'custom'` flag without a path would
    // render nothing, so the PetMascot `<img>` onError falls back to builtin
    // at render time). The `petIcons` library is untouched — switching the
    // active source does not delete saved icons.
    if (source === 'builtin') {
      set({ petIconSource: 'builtin', petIconPath: '' });
    } else {
      set({
        petIconSource: 'custom',
        petIconPath: path !== undefined ? path : get().petIconPath,
      });
    }
    persist();
  },

  addPetIcon: (path) => {
    // Append to the library (deduped) and select the new icon in one step —
    // the upload flow expects "I just uploaded this, show it" semantics.
    const cur = get().petIcons;
    const next = cur.includes(path) ? cur : [...cur, path];
    set({ petIcons: next, petIconSource: 'custom', petIconPath: path });
    persist();
  },

  removePetIcon: (path) => {
    // Drop from the library. If the removed path was the active selection,
    // fall back to the first remaining icon (keeps source='custom'); if the
    // library is now empty, revert to builtin so PetMascot doesn't render a
    // broken <img> with an empty src.
    const cur = get().petIcons;
    const next = cur.filter((p) => p !== path);
    const { petIconPath } = get();
    if (petIconPath === path) {
      if (next.length > 0) {
        set({ petIcons: next, petIconPath: next[0] });
      } else {
        set({ petIcons: [], petIconSource: 'builtin', petIconPath: '' });
      }
    } else {
      set({ petIcons: next });
    }
    persist();
  },

  resetPetIcons: () => {
    // "恢复默认" — clear the library AND the active selection in one shot.
    // Distinct from `setPetIcon('builtin')` which only flips the active
    // source (the library survives a temporary switch to builtin).
    set({ petIcons: [], petIconSource: 'builtin', petIconPath: '' });
    persist();
  },

  setPetSize: (size) => { set({ petSize: size }); persist(); },

  setPetOpacity: (opacity) => { set({ petOpacity: opacity }); persist(); },

  setPetClickThrough: (enabled) => { set({ petClickThrough: enabled }); persist(); },

  setNotificationForm: (form) => { set({ notificationForm: form }); persist(); },

  setCornerPlacement: (placement) => { set({ cornerPlacement: placement }); persist(); },

  setCornerTtlMs: (ttl) => { set({ cornerTtlMs: ttl }); persist(); },

  addBubbleUserTemplate: (template) => {
    // ponytail: replace by id — importing the same id twice is an update, not
    // a duplicate. Reject ids that collide with built-in ids by silently
    // prefixing `user:` — caller (settings UI) should pre-check, but this is
    // the safety net so a malicious import can't shadow built-ins.
    // ponytail: 'default' is the only built-in (Cloudia). The collision
    // guard stops a user upload from shadowing it.
    const builtInIds = ['default'];
    const id = builtInIds.includes(template.id) ? `user:${template.id}` : template.id;
    const cur = get().bubbleUserTemplates;
    const next = [...cur.filter((t) => t.id !== id), { ...template, id }];
    set({ bubbleUserTemplates: next });
    persist();
  },

  removeBubbleUserTemplate: (id) => {
    const cur = get().bubbleUserTemplates;
    const next = cur.filter((t) => t.id !== id);
    set({ bubbleUserTemplates: next });
    // If the active template was removed, fall back to default.
    if (get().bubbleActiveTemplateId === id) {
      set({ bubbleActiveTemplateId: 'default' });
    }
    persist();
  },

  setBubbleActiveTemplateId: (id) => {
    set({ bubbleActiveTemplateId: id });
    persist();
  },

  addBubbleAppToWhitelist: (app) => {
    const cur = get().bubbleAppWhitelist;
    const trimmed = app.trim();
    if (!trimmed) return;
    if (cur.includes(trimmed)) return;
    set({ bubbleAppWhitelist: [...cur, trimmed] });
    persist();
  },

  removeBubbleAppFromWhitelist: (app) => {
    const cur = get().bubbleAppWhitelist;
    set({ bubbleAppWhitelist: cur.filter((a) => a !== app) });
    persist();
  },

  addInboxItem: (payload) => {
    // ponytail: snapshot the payload as-is so the inbox row renders the same
    // title/text/kind and re-fires the same jump on click. Cap to
    // INBOX_MAX_ITEMS, dropping the oldest — a chatty source shouldn't grow
    // storage unbounded. Newest first (index 0 = most recent).
    const item: InboxItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      receivedAt: Date.now(),
      payload,
    };
    const cur = get().inboxItems;
    const next = [item, ...cur].slice(0, INBOX_MAX_ITEMS);
    set({ inboxItems: next });
    persist();
  },

  removeInboxItem: (id) => {
    set({ inboxItems: get().inboxItems.filter((i) => i.id !== id) });
    persist();
  },

  clearInbox: () => {
    if (get().inboxItems.length === 0) return;
    set({ inboxItems: [] });
    persist();
  },

  recordRecentExtension: (ext) => {
    // Move-to-front MRU, deduped, capped. Empty input is a no-op. A repeat
    // at the front is a full no-op so reopening the same tool doesn't write
    // disk / broadcast.
    const trimmed = ext.trim();
    if (!trimmed) return;
    const cur = get().recentExtensionIds;
    if (cur[0] === trimmed) return;
    const next = [trimmed, ...cur.filter((e) => e !== trimmed)].slice(
      0,
      RECENT_EXTENSIONS_MAX,
    );
    set({ recentExtensionIds: next });
    persist();
  },

  togglePinnedExtension: (id) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    const cur = get().pinnedExtensionIds;
    // Unpin first: removing is ALWAYS allowed, even at the cap — otherwise a
    // full 已固定 row would be a dead end.
    if (cur.includes(trimmed)) {
      set({ pinnedExtensionIds: cur.filter((e) => e !== trimmed) });
      persist();
      return;
    }
    // The 已固定 section is one fixed row of PINNED_EXTENSIONS_MAX tiles, so a
    // pin past the cap has nowhere to render. No-op rather than evicting the
    // oldest pin: silently un-pinning a tool the user chose to keep would be
    // a surprise (the UI hides the pin entry point once the row is full).
    if (cur.length >= PINNED_EXTENSIONS_MAX) return;
    // Append, not move-to-front: the pinned order is the user's own ordering.
    set({ pinnedExtensionIds: [...cur, trimmed] });
    persist();
  },

  hydrate: (blob) => {
    // Mirror the legacy settingsStore hydrate: build a working copy of the
    // persisted fields, run the migrations in-place (so a later migration
    // sees an earlier one's override), then apply the result as a patch.
    // Only the PERSIST_KEYS_PET fields participate.
    const saved: Record<string, unknown> = {};
    for (const k of PERSIST_KEYS_PET) {
      if (blob[k] !== undefined) saved[k] = blob[k];
    }

    // Position-unit migration: pre-fix `petPosVersion !== 1` saved the pet
    // and panel positions in PHYSICAL pixels, which on Retina placed the pet
    // at screen-center on launch (logical work-area math applied to physical
    // values). Discard the stale physical-pixel positions so the default-
    // position branch re-runs and the next save stores logical points.
    if (saved.petPosVersion !== 1) {
      saved.petPositionX = -1;
      saved.petPositionY = -1;
      saved.petPanelX = -1;
      saved.petPanelY = -1;
      saved.petPosVersion = 1;
    }

    // Pet window-size migration: pre-shrink saved positions assumed the
    // 120×120 window. After shrinking to 96×96, a saved position computed
    // against the old size may now leave the smaller window oddly placed.
    // Discard the saved position when the persisted `petSizeVersion`
    // mismatches the current `PET_SIZE_VERSION` so the default-position
    // branch re-runs with the new size; persist the new version so subsequent
    // launches are stable. 0 = pre-versioning / unset, so any existing user
    // migrates on next launch.
    if (saved.petSizeVersion !== PET_SIZE_VERSION) {
      // Only discard the pet WINDOW position, not the panel position — the
      // panel's own clamp on open handles a monitor/size change.
      saved.petPositionX = -1;
      saved.petPositionY = -1;
      saved.petSizeVersion = PET_SIZE_VERSION;
    }

    // Coerce a missing/invalid `petIconSource` to `'builtin'` (defensive — a
    // corrupt persisted state without the field would otherwise render
    // `undefined` in the mascot switch).
    if (isPetIconSource(saved.petIconSource)) {
      // keep petIconPath as persisted (may be '' or a real path)
    } else {
      saved.petIconSource = 'builtin';
      saved.petIconPath = '';
    }

    // Coerce `petIcons` to a string[] (defensive — a persisted state from
    // before this feature would have `undefined`, and a corrupt blob could
    // have non-array/non-string entries). Drops non-string entries rather
    // than failing the whole hydrate.
    if (!Array.isArray(saved.petIcons)) {
      saved.petIcons = [];
    } else {
      saved.petIcons = saved.petIcons.filter(
        (p: unknown): p is string => typeof p === 'string',
      );
    }

    // Legacy single-icon migration: a persisted state from before the
    // multi-icon library had `petIconPath` set without a `petIcons` array.
    // Fold the active path into the library so it shows up in the thumbnail
    // strip instead of being an "invisible active custom icon".
    if (typeof saved.petIconPath === 'string' && saved.petIconPath &&
        Array.isArray(saved.petIcons) && !saved.petIcons.includes(saved.petIconPath)) {
      saved.petIcons = [...saved.petIcons, saved.petIconPath];
    }

    // Coerce a missing/invalid `petSize` to the default (defensive — a
    // persisted state from before this feature would otherwise have
    // `undefined`, crashing the `PET_SIZE_TO_PX` lookup).
    if (!isPetSize(saved.petSize)) saved.petSize = PET_SIZE_DEFAULT;

    // Coerce a missing/invalid `petOpacity` to the default (defensive — a
    // persisted state from before this feature would otherwise have
    // `undefined`, which the Rust `set_pet_opacity` validation would reject).
    if (!isPetOpacity(saved.petOpacity)) saved.petOpacity = '100';

    // Coerce a missing `petClickThrough` to the default `false` (defensive
    // — a persisted state from before this feature would otherwise have
    // `undefined`, which the Rust `set_pet_click_through` would treat as
    // falsy anyway, but the store type expects a strict boolean).
    if (typeof saved.petClickThrough !== 'boolean') saved.petClickThrough = false;

    // Coerce a missing/invalid `notificationForm` to the default `'bubble'`
    // (defensive — a persisted state from before this feature would otherwise
    // have `undefined`, which would break the dispatcher's switch). A
    // persisted `'system'` (removed in PRD pet-popover-corner — OS native
    // was replaced by the in-app corner toast) is migrated to `'corner'`,
    // preserving user intent for "non-bubble" notifications.
    if (saved.notificationForm === 'system') saved.notificationForm = 'corner';
    if (!isNotificationForm(saved.notificationForm)) saved.notificationForm = 'bubble';

    // Coerce `cornerPlacement` to a valid CornerPlacement (default
    // `'bottomRight'`).
    if (!isCornerPlacement(saved.cornerPlacement)) saved.cornerPlacement = 'bottomRight';

    // Coerce `cornerTtlMs` to a valid CornerTtlMs (default 10000).
    if (!isCornerTtlMs(saved.cornerTtlMs)) saved.cornerTtlMs = 10000;

    // Coerce `bubbleUserTemplates` to BubbleTemplate[] (defensive — a corrupt
    // blob could have non-object entries or missing fields). Drop entries
    // missing `id`/`html` rather than failing the whole hydrate.
    if (!Array.isArray(saved.bubbleUserTemplates)) {
      saved.bubbleUserTemplates = [];
    } else {
      saved.bubbleUserTemplates = saved.bubbleUserTemplates.filter(
        (t: unknown): t is BubbleTemplate => {
          if (typeof t !== 'object' || t === null) return false;
          const o = t as Record<string, unknown>;
          return typeof o.id === 'string' && typeof o.html === 'string' && typeof o.css === 'string';
        },
      );
    }

    // Coerce `bubbleActiveTemplateId` to a string (default `'default'`).
    if (typeof saved.bubbleActiveTemplateId !== 'string') {
      saved.bubbleActiveTemplateId = 'default';
    }

    // Coerce `bubbleAppWhitelist` to a string[].
    if (!Array.isArray(saved.bubbleAppWhitelist)) {
      saved.bubbleAppWhitelist = [];
    } else {
      saved.bubbleAppWhitelist = saved.bubbleAppWhitelist.filter(
        (a: unknown): a is string => typeof a === 'string',
      );
    }

    // Coerce `inboxItems` to InboxItem[]. Drop entries missing id/receivedAt
    // or with a non-object payload — a corrupt blob shouldn't fail the whole
    // hydrate. `payload.text` is the only required field on PetBubblePayload,
    // so require it for kept entries.
    if (!Array.isArray(saved.inboxItems)) {
      saved.inboxItems = [];
    } else {
      saved.inboxItems = saved.inboxItems.filter(
        (i: unknown): i is InboxItem => {
          if (typeof i !== 'object' || i === null) return false;
          const o = i as Record<string, unknown>;
          return typeof o.id === 'string' &&
            typeof o.receivedAt === 'number' &&
            typeof o.payload === 'object' && o.payload !== null &&
            typeof (o.payload as { text?: unknown }).text === 'string';
        },
      );
    }

    // Coerce the id lists to string[] (defensive — corrupt blob). Both lists
    // feed a fixed-width tile row, so a dirty blob must neither crash the
    // launcher nor push tiles past the row they are laid out in.
    saved.recentExtensionIds = coerceExtensionIdList(
      saved.recentExtensionIds,
      RECENT_EXTENSIONS_MAX,
    );
    // `saved` only carries keys the blob ACTUALLY had. Coercing an ABSENT
    // `pinnedExtensionIds` would overwrite the store DEFAULT
    // (`['builtin:ai-chat']`) with `[]`, and the default would never survive a
    // launch — so only a key the blob carried is coerced. An explicit `[]` (the
    // user unpinned everything) IS honoured and never re-seeded.
    if ('pinnedExtensionIds' in saved) {
      saved.pinnedExtensionIds = coerceExtensionIdList(
        saved.pinnedExtensionIds,
        PINNED_EXTENSIONS_MAX,
      );
    }

    // Apply the migrated working copy as a patch. The cast is safe — every
    // key in `saved` came from PERSIST_KEYS_PET (typed fields).
    set(saved as Partial<PetState>);
  },
}));

const persist = registerPersistSlice({
  name: 'pet',
  keys: PERSIST_KEYS_PET,
  getState: () => usePetStore.getState() as unknown as Record<string, unknown>,
  hydrate: (blob) => usePetStore.getState().hydrate(blob),
});

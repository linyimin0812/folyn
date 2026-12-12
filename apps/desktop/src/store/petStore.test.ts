import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { usePetStore, PINNED_EXTENSIONS_MAX } from './petStore';
import { storageClient } from '@/utils/storageClient';
import { markSettingsHydrated } from './settingsPersistence';
import { PET_SIZE_VERSION, PET_SIZE_DEFAULT } from '@/components/pet/petPosition';

beforeEach(() => {
  storageClient.__resetForTesting();
  markSettingsHydrated();
  vi.useFakeTimers();
  usePetStore.setState({
    petModeEnabled: false,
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
    notificationForm: 'bubble',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePetStore setters', () => {
  it('setPetModeEnabled updates state but is deliberately NOT persisted', () => {
    // fix(pet): stop persisting petModeEnabled so the default true always
    // wins on launch — an off-state saved last session must not hide the pet.
    const setSpy = vi.spyOn(storageClient, 'set');
    usePetStore.getState().setPetModeEnabled(true);
    expect(usePetStore.getState().petModeEnabled).toBe(true);
    vi.advanceTimersByTime(400);
    const payload = setSpy.mock.calls[setSpy.mock.calls.length - 1][1] as Record<string, unknown>;
    expect(payload.petModeEnabled).toBeUndefined();
    setSpy.mockRestore();
  });

  it('setPetPosition updates X/Y', () => {
    usePetStore.getState().setPetPosition(120, 340);
    expect(usePetStore.getState().petPositionX).toBe(120);
    expect(usePetStore.getState().petPositionY).toBe(340);
  });

  it('setPetPanelWidth updates the width (the only persisted panel dimension)', () => {
    usePetStore.getState().setPetPanelWidth(420);
    expect(usePetStore.getState().petPanelWidth).toBe(420);
  });

  it('setPetIcon builtin clears path', () => {
    usePetStore.getState().setPetIcon('builtin');
    expect(usePetStore.getState().petIconSource).toBe('builtin');
    expect(usePetStore.getState().petIconPath).toBe('');
  });

  it('setPetIcon custom sets path', () => {
    usePetStore.getState().setPetIcon('custom', '/abs/path/icon.png');
    expect(usePetStore.getState().petIconSource).toBe('custom');
    expect(usePetStore.getState().petIconPath).toBe('/abs/path/icon.png');
  });

  it('setPetIcon custom without path keeps existing', () => {
    usePetStore.getState().setPetIcon('custom', '/abs/path/icon.png');
    usePetStore.getState().setPetIcon('custom');
    expect(usePetStore.getState().petIconPath).toBe('/abs/path/icon.png');
  });

  it('addPetIcon appends to library and selects', () => {
    usePetStore.getState().addPetIcon('/a.png');
    expect(usePetStore.getState().petIcons).toEqual(['/a.png']);
    expect(usePetStore.getState().petIconSource).toBe('custom');
    expect(usePetStore.getState().petIconPath).toBe('/a.png');
    // Adding the same path does not duplicate.
    usePetStore.getState().addPetIcon('/a.png');
    expect(usePetStore.getState().petIcons).toEqual(['/a.png']);
    // A second upload selects it and appends.
    usePetStore.getState().addPetIcon('/b.png');
    expect(usePetStore.getState().petIcons).toEqual(['/a.png', '/b.png']);
    expect(usePetStore.getState().petIconPath).toBe('/b.png');
  });

  it('removePetIcon falls back to first survivor when active is removed', () => {
    usePetStore.getState().addPetIcon('/a.png');
    usePetStore.getState().addPetIcon('/b.png');
    usePetStore.getState().removePetIcon('/b.png');
    expect(usePetStore.getState().petIcons).toEqual(['/a.png']);
    expect(usePetStore.getState().petIconSource).toBe('custom');
    expect(usePetStore.getState().petIconPath).toBe('/a.png');
  });

  it('removePetIcon reverts to builtin when library empties', () => {
    usePetStore.getState().addPetIcon('/a.png');
    usePetStore.getState().removePetIcon('/a.png');
    expect(usePetStore.getState().petIcons).toEqual([]);
    expect(usePetStore.getState().petIconSource).toBe('builtin');
    expect(usePetStore.getState().petIconPath).toBe('');
  });

  it('resetPetIcons clears library and active selection', () => {
    usePetStore.getState().addPetIcon('/a.png');
    usePetStore.getState().addPetIcon('/b.png');
    usePetStore.getState().resetPetIcons();
    expect(usePetStore.getState().petIcons).toEqual([]);
    expect(usePetStore.getState().petIconSource).toBe('builtin');
    expect(usePetStore.getState().petIconPath).toBe('');
  });

  it('setPetIcon builtin preserves the library', () => {
    usePetStore.getState().addPetIcon('/a.png');
    usePetStore.getState().setPetIcon('builtin');
    expect(usePetStore.getState().petIconSource).toBe('builtin');
    expect(usePetStore.getState().petIconPath).toBe('');
    expect(usePetStore.getState().petIcons).toEqual(['/a.png']);
  });

  it('setPetSize updates', () => {
    usePetStore.getState().setPetSize('150');
    expect(usePetStore.getState().petSize).toBe('150');
  });

  it('setNotificationForm updates', () => {
    usePetStore.getState().setNotificationForm('system');
    expect(usePetStore.getState().notificationForm).toBe('system');
  });
});

describe('usePetStore.hydrate', () => {
  it('discards stale physical-pixel positions when petPosVersion !== 1', () => {
    usePetStore.getState().hydrate({
      petPosVersion: 0,
      petPositionX: 500,
      petPositionY: 600,
      petPanelX: 100,
      petPanelY: 200,
    });
    const s = usePetStore.getState();
    expect(s.petPositionX).toBe(-1);
    expect(s.petPositionY).toBe(-1);
    expect(s.petPanelX).toBe(-1);
    expect(s.petPanelY).toBe(-1);
    expect(s.petPosVersion).toBe(1);
  });

  it('discards pet window position when petSizeVersion mismatches', () => {
    usePetStore.getState().hydrate({
      petPosVersion: 1,
      petSizeVersion: 0,
      petPositionX: 300,
      petPositionY: 400,
    });
    const s = usePetStore.getState();
    expect(s.petPositionX).toBe(-1);
    expect(s.petPositionY).toBe(-1);
    expect(s.petSizeVersion).toBe(PET_SIZE_VERSION);
  });

  it('coerces invalid petIconSource to builtin', () => {
    usePetStore.getState().hydrate({ petIconSource: 'bogus', petIconPath: '/x' });
    expect(usePetStore.getState().petIconSource).toBe('builtin');
    expect(usePetStore.getState().petIconPath).toBe('');
  });

  it('coerces non-array petIcons to empty', () => {
    usePetStore.getState().hydrate({ petIcons: 'not-an-array' });
    expect(usePetStore.getState().petIcons).toEqual([]);
  });

  it('drops non-string entries from petIcons', () => {
    usePetStore.getState().hydrate({ petIcons: ['/a.png', 7, null, '/b.png'] });
    expect(usePetStore.getState().petIcons).toEqual(['/a.png', '/b.png']);
  });

  it('migrates a legacy single-icon path into the library', () => {
    usePetStore.getState().hydrate({
      petIconSource: 'custom',
      petIconPath: '/abs/pet-icon.png',
    });
    expect(usePetStore.getState().petIcons).toEqual(['/abs/pet-icon.png']);
    expect(usePetStore.getState().petIconPath).toBe('/abs/pet-icon.png');
  });

  it('coerces invalid petSize to default', () => {
    usePetStore.getState().hydrate({ petSize: 'bogus' });
    expect(usePetStore.getState().petSize).toBe(PET_SIZE_DEFAULT);
  });

  it('coerces invalid notificationForm to bubble', () => {
    usePetStore.getState().hydrate({ notificationForm: 'bogus' });
    expect(usePetStore.getState().notificationForm).toBe('bubble');
  });

  it('keeps valid persisted pet position when versions match', () => {
    usePetStore.getState().hydrate({
      petPosVersion: 1,
      petSizeVersion: PET_SIZE_VERSION,
      petPositionX: 250,
      petPositionY: 350,
      petPanelX: 10,
      petPanelY: 20,
      petPanelWidth: 440,
      petIconSource: 'custom',
      petIconPath: '/abs/pet.png',
      petSize: '150',
      notificationForm: 'corner',
    });
    const s = usePetStore.getState();
    expect(s.petPositionX).toBe(250);
    expect(s.petPositionY).toBe(350);
    expect(s.petPanelX).toBe(10);
    expect(s.petPanelY).toBe(20);
    expect(s.petPanelWidth).toBe(440);
    // petModeEnabled is deliberately not persisted — it is absent from the
    // blob above and stays at whatever the store already holds.
    expect(s.petIconSource).toBe('custom');
    expect(s.petIconPath).toBe('/abs/pet.png');
    expect(s.petSize).toBe('150');
    expect(s.notificationForm).toBe('corner');
  });
});

// ── recordRecentExtension (PRD 09-19-pet-search-recents) ──
// MRU list of recently used EXTENSION ids (builtin:translation, carousel, …)
// feeding the pet-panel search's 最近使用 chip row: move-to-front, dedupe,
// cap, and a no-op when the id already sits at the front (reopening the same
// tool doesn't write disk / broadcast).
describe('usePetStore.recordRecentExtension', () => {
  beforeEach(() => {
    usePetStore.setState({ recentExtensionIds: [] });
  });

  it('records a new extension id at the front', () => {
    usePetStore.getState().recordRecentExtension('builtin:translation');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['builtin:translation']);
    usePetStore.getState().recordRecentExtension('carousel');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['carousel', 'builtin:translation']);
  });

  it('moves an existing id to the front (dedupe)', () => {
    usePetStore.setState({ recentExtensionIds: ['builtin:translation', 'builtin:inbox', 'carousel'] });
    usePetStore.getState().recordRecentExtension('builtin:translation');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['builtin:translation', 'builtin:inbox', 'carousel']);
  });

  it('trims, ignores empty input', () => {
    usePetStore.getState().recordRecentExtension('  carousel ');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['carousel']);
    usePetStore.getState().recordRecentExtension('');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['carousel']);
  });

  it('caps the list at RECENT_EXTENSIONS_MAX, dropping the oldest', () => {
    for (let i = 1; i <= 10; i++) usePetStore.getState().recordRecentExtension(`ext${i}`);
    const list = usePetStore.getState().recentExtensionIds;
    expect(list).toHaveLength(8);
    expect(list[0]).toBe('ext10');
    expect(list).not.toContain('ext1');
    expect(list).not.toContain('ext2');
  });

  it('no-ops (no persist) when the id is already at the front', () => {
    usePetStore.setState({ recentExtensionIds: ['builtin:inbox', 'carousel'] });
    const setSpy = vi.spyOn(storageClient, 'set');
    usePetStore.getState().recordRecentExtension('builtin:inbox');
    expect(usePetStore.getState().recentExtensionIds).toEqual(['builtin:inbox', 'carousel']);
    expect(setSpy).not.toHaveBeenCalled();
    setSpy.mockRestore();
  });

  it('recentExtensionIds is a persisted pet-slice key', async () => {
    const persistKeys = (await import('./petStore')).PERSIST_KEYS_PET;
    expect(persistKeys).toContain('recentExtensionIds');
  });

  it('hydrate coerces non-string entries and caps the list', () => {
    usePetStore.getState().hydrate({
      recentExtensionIds: ['builtin:translation', 42, null, 'carousel', ...Array.from({ length: 12 }, (_, i) => `x${i}`)],
    });
    const list = usePetStore.getState().recentExtensionIds;
    expect(list.every((e) => typeof e === 'string')).toBe(true);
    expect(list).toHaveLength(8);
    expect(list).toContain('builtin:translation');
    expect(list).toContain('carousel');
  });

  it('ignores the legacy `recentExtensions` key (file extensions from the old semantics)', () => {
    // The list used to hold FILE extensions ('md', 'png') under the key
    // `recentExtensions`. When the semantics changed to extension ids the
    // key was renamed so stale file extensions can't hydrate as bogus
    // "extensions" — hydrate only picks PERSIST_KEYS_PET keys, and the old
    // key is dropped from pet.json on the next persist.
    usePetStore.getState().hydrate({ recentExtensions: ['md', 'png'] });
    expect(usePetStore.getState().recentExtensionIds).toEqual([]);
  });
});

// ── togglePinnedExtension (PRD 12-11-pet-panel-pinned-extensions) ──
// The 已固定 tile row. Unlike the MRU this is a FIXED-ORDER list (append, no
// move-to-front) capped at one grid row: unpinning is always allowed, pinning
// past the cap is a no-op (the UI hides the pin entry point at the cap).
describe('usePetStore.togglePinnedExtension', () => {
  beforeEach(() => {
    usePetStore.setState({ pinnedExtensionIds: [] });
  });

  it('appends a new id in user order (no move-to-front)', () => {
    usePetStore.getState().togglePinnedExtension('builtin:translation');
    usePetStore.getState().togglePinnedExtension('carousel');
    expect(usePetStore.getState().pinnedExtensionIds).toEqual([
      'builtin:translation',
      'carousel',
    ]);
    // Pinning something twice unpins it — never a silent re-append.
    usePetStore.getState().togglePinnedExtension('builtin:translation');
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['carousel']);
    usePetStore.getState().togglePinnedExtension('builtin:translation');
    expect(usePetStore.getState().pinnedExtensionIds).toEqual([
      'carousel',
      'builtin:translation',
    ]);
  });

  it('trims the id and ignores empty input', () => {
    usePetStore.getState().togglePinnedExtension('  carousel ');
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['carousel']);
    usePetStore.getState().togglePinnedExtension('');
    usePetStore.getState().togglePinnedExtension('   ');
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['carousel']);
  });

  it('caps pinning at PINNED_EXTENSIONS_MAX but always allows unpinning', () => {
    for (let i = 1; i <= PINNED_EXTENSIONS_MAX; i++) {
      usePetStore.getState().togglePinnedExtension(`ext${i}`);
    }
    expect(usePetStore.getState().pinnedExtensionIds).toHaveLength(PINNED_EXTENSIONS_MAX);

    const setSpy = vi.spyOn(storageClient, 'set');
    usePetStore.getState().togglePinnedExtension('ext8');
    // No-op, and no persist write for a refused pin.
    expect(usePetStore.getState().pinnedExtensionIds).toHaveLength(PINNED_EXTENSIONS_MAX);
    expect(usePetStore.getState().pinnedExtensionIds).not.toContain('ext8');
    expect(setSpy).not.toHaveBeenCalled();
    setSpy.mockRestore();

    // A full row is not a dead end: unpin, then the freed slot is usable.
    usePetStore.getState().togglePinnedExtension('ext1');
    expect(usePetStore.getState().pinnedExtensionIds).not.toContain('ext1');
    usePetStore.getState().togglePinnedExtension('ext8');
    expect(usePetStore.getState().pinnedExtensionIds).toContain('ext8');
  });

  it('persists the pinned list as a pet-slice key', async () => {
    const persistKeys = (await import('./petStore')).PERSIST_KEYS_PET;
    expect(persistKeys).toContain('pinnedExtensionIds');
  });

  it('hydrate coerces a dirty blob into a clean, deduped, capped array', () => {
    usePetStore.getState().hydrate({
      pinnedExtensionIds: [
        'carousel',
        42,
        null,
        '  builtin:inbox  ',
        '',
        'carousel',
        ...Array.from({ length: 12 }, (_, i) => `x${i}`),
      ],
    });
    const list = usePetStore.getState().pinnedExtensionIds;
    expect(list).toHaveLength(PINNED_EXTENSIONS_MAX);
    expect(list[0]).toBe('carousel');
    // Trimmed, and the duplicate 'carousel' is not repeated.
    expect(list[1]).toBe('builtin:inbox');
    expect(list.filter((e) => e === 'carousel')).toHaveLength(1);
    expect(list.every((e) => typeof e === 'string' && e === e.trim() && e !== '')).toBe(true);
  });

  it('hydrate defaults a non-array to [] instead of throwing', () => {
    usePetStore.setState({ pinnedExtensionIds: ['carousel'] });
    usePetStore.getState().hydrate({ pinnedExtensionIds: 'nope' });
    expect(usePetStore.getState().pinnedExtensionIds).toEqual([]);
  });

  it('ships no pinned tiles by default', async () => {
    // The store module default (read before hydrate ever runs) is an empty
    // 已固定 row. Re-importing to read the pure default would re-create the
    // store, so assert via the initial value captured at module load.
    const { usePetStore: store } = await import('./petStore');
    expect(store.getInitialState().pinnedExtensionIds).toEqual([]);
  });

  it('hydrate without the key keeps the current pins', () => {
    usePetStore.setState({ pinnedExtensionIds: ['carousel'] });
    usePetStore.getState().hydrate({ petPosVersion: 1 });
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['carousel']);
  });

  it('hydrate honours an explicitly empty pinned array (user unpinned everything)', () => {
    usePetStore.setState({ pinnedExtensionIds: ['carousel'] });
    usePetStore.getState().hydrate({ pinnedExtensionIds: [] });
    expect(usePetStore.getState().pinnedExtensionIds).toEqual([]);
  });

  it('hydrate drops the retired AI chat id (removed feature, invisible slot)', () => {
    // The AI chat builtin was removed entirely. A blob from an older build may
    // still carry its pin; it renders to nothing, so keeping it would silently
    // consume one of the PINNED_EXTENSIONS_MAX slots forever.
    usePetStore.getState().hydrate({
      pinnedExtensionIds: ['builtin:ai-chat', 'carousel'],
    });
    expect(usePetStore.getState().pinnedExtensionIds).toEqual(['carousel']);
  });
});

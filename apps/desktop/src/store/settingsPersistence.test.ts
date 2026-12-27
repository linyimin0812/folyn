import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { storageClient } from '@/utils/storageClient';
import { useAppearanceStore } from './appearanceStore';
import { useEditorPrefsStore } from './editorPrefsStore';
import { useVaultConfigStore } from './vaultConfigStore';
import { useAiConfigStore } from './aiConfigStore';
import { usePrefsStore, DEFAULT_SHORTCUTS } from './prefsStore';
import { usePetStore } from './petStore';
import {
  loadSettings,
  hydrateAllStores,
  persistNow,
  markSettingsHydrated,
  __resetSettingsHydrationForTesting,
} from './settingsPersistence';
import { PET_SIZE_VERSION } from '@/components/pet/petPosition';

beforeEach(() => {
  storageClient.__resetForTesting();
  markSettingsHydrated();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Reset every new store to its module defaults so a test starts clean. */
function resetAllDefaults() {
  useAppearanceStore.setState({
    theme: 'light', fontFamily: 'Sora', fontSize: 14, lineHeight: 1.7, showAiPanel: true,
    showStatusBar: true, showHiddenFiles: true, enableWikiPanel: true,
    excludePatterns:
      'node_modules\n.git\n.DS_Store\ndist\n.next\n.folyn-tmp\n__wiki__\n__reports__',
    linkOpenMode: 'external', vaultName: 'my-vault',
  }, false);
  useEditorPrefsStore.setState({
    editorFont: 'DM Mono', editorFontSize: 13, tabSize: 4, wrapColumn: 80,
    showLineNumbers: true, syntaxHighlight: true, autoSave: true, spellCheck: false,
  }, false);
  useVaultConfigStore.setState({
    vaultPath: '~/Documents/folyn/my-notes', imagePath: 'assets/images/',
    docExtension: '.md', watchFileChanges: true, trashOnDelete: true,
  }, false);
  useAiConfigStore.setState({
    cliAdapter: 'claude', cliPaths: {}, chatProvider: 'anthropic',
    chatModel: 'claude-sonnet-4-6', chatApiKey: '', chatBaseUrl: '',
  }, false);
  usePrefsStore.setState({
    fileTemplates: { md: '# {{title}}\n\n' }, shortcuts: [...DEFAULT_SHORTCUTS],
  }, false);
  usePetStore.setState({
    petModeEnabled: false, petPositionX: -1, petPositionY: -1,
    petPanelX: -1, petPanelY: -1, petPanelWidth: -1,
    petPosVersion: 1, petIconSource: 'builtin',
    petIconPath: '', petSizeVersion: 0, petSize: '100', notificationForm: 'bubble',
  }, false);
}

describe('settingsPersistence round-trip', () => {
  beforeEach(resetAllDefaults);

  it('mutate → persist → reload restores every store', async () => {
    // Mutate a field in each store via the dedicated setter.
    useAppearanceStore.getState().setVaultName('rt-vault');
    useEditorPrefsStore.getState().setTabSize(2);
    useVaultConfigStore.getState().setDocExtension('.org');
    useAiConfigStore.getState().setChatModel('rt-model');
    usePetStore.getState().setPetSize('150');

    // Flush the debounced persist.
    vi.advanceTimersByTime(400);

    // Reload from storageClient into a fresh (reset) set of stores.
    resetAllDefaults();
    await loadSettings();

    expect(useAppearanceStore.getState().vaultName).toBe('rt-vault');
    expect(useEditorPrefsStore.getState().tabSize).toBe(2);
    expect(useVaultConfigStore.getState().docExtension).toBe('.org');
    expect(useAiConfigStore.getState().chatModel).toBe('rt-model');
    expect(usePetStore.getState().petSize).toBe('150');
  });

  it('missing fields keep defaults on load', async () => {
    // Persist only one field.
    useEditorPrefsStore.getState().setTabSize(8);
    vi.advanceTimersByTime(400);

    resetAllDefaults();
    await loadSettings();

    // The one mutated field round-trips.
    expect(useEditorPrefsStore.getState().tabSize).toBe(8);
    // Everything else stays at defaults.
    expect(useAppearanceStore.getState().vaultName).toBe('my-vault');
  });

  it('null blob (first launch) loads nothing without throwing', async () => {
    const blob = await loadSettings();
    expect(blob).toBeNull();
    // Stores stay at defaults.
    expect(useAppearanceStore.getState().theme).toBe('light');
  });
});

describe('settingsPersistence fan-out from legacy settings:all blob', () => {
  beforeEach(resetAllDefaults);

  it('dispatches a full legacy blob to the right stores', () => {
    // A blob shaped exactly like the legacy settingsStore would persist.
    const legacyBlob: Record<string, unknown> = {
      theme: 'dark',
      fontSize: 18,
      lineHeight: 2,
      showAiPanel: false,
      showStatusBar: false,
      showHiddenFiles: false,
      enableWikiPanel: false,
      excludePatterns: 'node_modules\n__wiki__',
      linkOpenMode: 'internal',
      vaultName: 'legacy-vault',
      editorFont: 'JetBrains Mono',
      editorFontSize: 16,
      tabSize: 2,
      wrapColumn: 100,
      showLineNumbers: false,
      syntaxHighlight: false,
      autoSave: false,
      spellCheck: true,
      vaultPath: '/legacy/vault',
      imagePath: '/legacy/img',
      docExtension: '.txt',
      watchFileChanges: false,
      trashOnDelete: false,
      cliAdapter: 'gemini',
      cliPaths: { gemini: '/bin/gemini' },
      chatProvider: 'openai',
      chatModel: 'gpt-4o',
      chatApiKey: 'sk-legacy',
      chatBaseUrl: 'https://api.legacy',
      fileTemplates: { md: '# {{title}}\n' },
      shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })),
      petModeEnabled: true,
      petPositionX: 250,
      petPositionY: 350,
      petPanelX: 10,
      petPanelY: 20,
      petPanelWidth: 440,
      // Legacy keys from the removed two-height panel (chat body in the panel):
      // they must be IGNORED, not migrated.
      petPanelHeight: 620,
      petPanelSizeVersion: 1,
      petPosVersion: 1,
      petIconSource: 'custom',
      petIconPath: '/abs/pet.png',
      petSizeVersion: 3, // matches PET_SIZE_VERSION
      petSize: '150',
      notificationForm: 'corner',
    };

    hydrateAllStores(legacyBlob);

    // Appearance
    expect(useAppearanceStore.getState().theme).toBe('dark');
    expect(useAppearanceStore.getState().fontSize).toBe(18);
    expect(useAppearanceStore.getState().showAiPanel).toBe(false);
    expect(useAppearanceStore.getState().linkOpenMode).toBe('internal');
    expect(useAppearanceStore.getState().vaultName).toBe('legacy-vault');
    // Exclude rules are honoured verbatim: a deleted default must not be
    // re-added on the way in.
    expect(useAppearanceStore.getState().excludePatterns).toBe('node_modules\n__wiki__');

    // Editor prefs
    expect(useEditorPrefsStore.getState().editorFont).toBe('JetBrains Mono');
    expect(useEditorPrefsStore.getState().tabSize).toBe(2);
    expect(useEditorPrefsStore.getState().spellCheck).toBe(true);

    // Vault config
    expect(useVaultConfigStore.getState().vaultPath).toBe('/legacy/vault');
    expect(useVaultConfigStore.getState().docExtension).toBe('.txt');

    // AI config
    expect(useAiConfigStore.getState().cliAdapter).toBe('gemini');
    expect(useAiConfigStore.getState().chatProvider).toBe('openai');
    // ponytail: chatApiKey is now a flat mirror of providerSettings[chatProvider],
    // loaded by loadFromDisk() (not hydrate). The legacy flat key is migrated
    // to providerSettings.openai.apiKey on the next loadFromDisk() call.
    expect(useAiConfigStore.getState().chatApiKey).toBe('');

    // Prefs
    expect(usePrefsStore.getState().fileTemplates.md).toBe('# {{title}}\n');

    // Pet
    // petModeEnabled is deliberately not persisted (default true always wins
    // on launch) — a legacy blob carrying it is ignored, not restored.
    expect(usePetStore.getState().petModeEnabled).toBe(false);
    expect(usePetStore.getState().petPositionX).toBe(250);
    // The persisted width survives; the removed chat-height/version keys are
    // simply dropped from the slice.
    expect(usePetStore.getState().petPanelWidth).toBe(440);
    expect('petPanelHeight' in usePetStore.getState()).toBe(false);
    expect('petPanelSizeVersion' in usePetStore.getState()).toBe(false);
    expect(usePetStore.getState().petIconSource).toBe('custom');
    expect(usePetStore.getState().petSize).toBe('150');
    expect(usePetStore.getState().notificationForm).toBe('corner');
  });

  it('applies every migration to a pre-split blob (old user restart = zero-perception)', () => {
    // A blob exactly as an old user's settingsStore would have written before
    // the split: pre-migration values that the hydrate path must fix up.
    const oldBlob: Record<string, unknown> = {
      theme: 'dark',
      excludePatterns: 'node_modules\n.git\n__wiki__', // missing later built-in dirs
      vaultName: 'old-vault',
      // Shortcuts persisted before togglePetPanel was added → backfill appends it.
      shortcuts: DEFAULT_SHORTCUTS.filter((s) => s.id !== 'togglePetPanel').map((s) => ({ ...s })),
      // Pre-fix positions saved as PHYSICAL px (petPosVersion !== 1) → discard.
      petPosVersion: 0,
      petPositionX: 999,
      petPositionY: 888,
      petPanelX: 777,
      petPanelY: 666,
      // Pre-versioning pet size (mismatches PET_SIZE_VERSION) → discard pet pos.
      petSizeVersion: 0,
      // Invalid enum values → coerce to defaults.
      petIconSource: 'bogus',
      petIconPath: '/stale',
      petSize: 'enormous',
      notificationForm: 'bogus',
    };

    hydrateAllStores(oldBlob);

    // appearanceStore: the saved list is migrated as-is (no defaults re-added).
    expect(useAppearanceStore.getState().excludePatterns).toBe('node_modules\n.git\n__wiki__');
    expect(useAppearanceStore.getState().vaultName).toBe('old-vault');

    // prefsStore: togglePetPanel backfilled.
    const scIds = usePrefsStore.getState().shortcuts.map((s) => s.id);
    expect(scIds).toContain('togglePetPanel');
    expect(scIds.length).toBe(DEFAULT_SHORTCUTS.length);

    // petStore: stale physical-px positions discarded; invalid enums coerced.
    const pet = usePetStore.getState();
    expect(pet.petPositionX).toBe(-1);
    expect(pet.petPositionY).toBe(-1);
    expect(pet.petPanelX).toBe(-1);
    expect(pet.petPanelY).toBe(-1);
    expect(pet.petPosVersion).toBe(1);
    expect(pet.petSizeVersion).toBe(PET_SIZE_VERSION);
    expect(pet.petIconSource).toBe('builtin');
    expect(pet.petIconPath).toBe('');
    expect(['50', '75', '100', '125', '150']).toContain(pet.petSize);
    expect(pet.notificationForm).toBe('bubble');
  });
});

describe('settingsPersistence single writer', () => {
  beforeEach(resetAllDefaults);

  it('writes each slice to its own file via storageClient.set(slice.name, ...)', () => {
    const setSpy = vi.spyOn(storageClient, 'set');
    useAppearanceStore.getState().setVaultName('a');
    useEditorPrefsStore.getState().setTabSize(2);
    usePetStore.getState().setPetSize('150');
    vi.advanceTimersByTime(400);
    // One debounced flush → one storageClient.set call per slice.
    const calls = new Map(setSpy.mock.calls.map(([k, v]) => [k as string, v]));
    expect(calls.get('appearance')?.vaultName).toBe('a');
    expect(calls.get('editorPrefs')?.tabSize).toBe(2);
    expect(calls.get('pet')?.petSize).toBe('150');
    // Slices are isolated — appearance's payload carries no editorPrefs or pet keys.
    expect(calls.get('appearance')?.tabSize).toBeUndefined();
    expect(calls.get('editorPrefs')?.petSize).toBeUndefined();
    setSpy.mockRestore();
  });

  it('changing one appearance field writes only the appearance slice, not every slice', () => {
    // ponytail: per-slice persist closure — a setter in slice X must write
    // ONLY slice X's file. The old global persist loop wrote every
    // registered slice on every setter, so setVaultName('x') scheduled
    // storageClient.set for all slices (appearance + prefs + editorPrefs
    // + pet + voice + vault + modelRegistry + aiConfig). The
    // bound closure cuts that to one. This test fails if the per-slice
    // persist contract regresses (e.g. someone reverts to a global loop).
    const setSpy = vi.spyOn(storageClient, 'set');
    useAppearanceStore.getState().setVaultName('solo');
    vi.advanceTimersByTime(400);
    const sliceNames = setSpy.mock.calls.map(([k]) => k as string);
    expect(sliceNames).toEqual(['appearance']);
    setSpy.mockRestore();
  });
});

describe('settingsPersistence flush-on-quit', () => {
  beforeEach(resetAllDefaults);

  it('persistNow writes through without waiting for the 300ms debounce', async () => {
    // Mutate a field WITHOUT advancing the debounce timer — simulates the
    // user changing a setting and quitting within 300ms.
    useAppearanceStore.getState().setVaultName('quit-flush');
    // persistNow must cancel the pending debounce + write to disk now.
    await persistNow();
    // Reset store + cache, reload — the value must round-trip even though
    // the 300ms debounce never fired.
    storageClient.__resetForTesting();
    useAppearanceStore.setState({ vaultName: 'my-vault' }, false);
    await loadSettings();
    expect(useAppearanceStore.getState().vaultName).toBe('quit-flush');
  });
});

describe('settingsPersistence pre-hydration persist gate', () => {
  beforeEach(() => {
    storageClient.__resetForTesting();
    __resetSettingsHydrationForTesting();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('setters before hydration never write the default slice over disk', async () => {
    // Regression: at launch the main window can receive automated events
    // (e.g. pet://visibility-changed → setPetModeEnabled) before
    // loadSettings() finishes hydrating. The store is still at DEFAULTS, so
    // persisting would overwrite ~/.folyn/storage/pet.json (and the other
    // slice files) with empty state — and loadSettings would then hydrate
    // FROM the poisoned cache, losing the user's saved settings (pet icon
    // library, appearance, …) on every restart. The gate must drop these
    // pre-hydration writes entirely.
    const setSpy = vi.spyOn(storageClient, 'set');

    usePetStore.getState().setPetModeEnabled(true);
    vi.advanceTimersByTime(400);
    expect(setSpy).not.toHaveBeenCalled();

    // persistNow on quit has the same hazard — skip it too while unhydrated.
    await persistNow();
    expect(setSpy).not.toHaveBeenCalled();
    setSpy.mockRestore();
  });

  it('setters persist normally once hydration completes', async () => {
    const setSpy = vi.spyOn(storageClient, 'set');
    await loadSettings();
    usePetStore.getState().setPetModeEnabled(false);
    vi.advanceTimersByTime(400);
    expect(setSpy).toHaveBeenCalled();
    setSpy.mockRestore();
  });
});

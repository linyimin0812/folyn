import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useAppearanceStore } from './appearanceStore';
import { storageClient } from '@/utils/storageClient';
import { markSettingsHydrated } from './settingsPersistence';

beforeEach(() => {
  storageClient.__resetForTesting();
  markSettingsHydrated();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function resetAppearanceDefaults() {
  useAppearanceStore.setState({
    theme: 'light',
    fontFamily: 'Sora',
    fontSize: 14,
    lineHeight: 1.7,
    showAiPanel: true,
    showStatusBar: true,
    showHiddenFiles: true,
    excludePatterns:
      'node_modules\n.git\n.DS_Store\ndist\n.next\n.folyn-tmp\n__reports__\n__attachments__\n__study__',
    excludePatternsVaultId: null,
    excludePatternsByVault: {},
    linkOpenMode: 'external',
    vaultName: 'my-vault',
  });
}

describe('useAppearanceStore setters', () => {
  beforeEach(resetAppearanceDefaults);

  it('toggleTheme flips light/dark', () => {
    useAppearanceStore.getState().toggleTheme();
    expect(useAppearanceStore.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    useAppearanceStore.getState().toggleTheme();
    expect(useAppearanceStore.getState().theme).toBe('light');
  });

  it('toggleTheme persists the new theme', () => {
    const setSpy = vi.spyOn(storageClient, 'set');
    useAppearanceStore.getState().toggleTheme();
    vi.advanceTimersByTime(400);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const payload = setSpy.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.theme).toBe('dark');
    setSpy.mockRestore();
  });

  it('setTheme applies explicit theme + data attr', () => {
    useAppearanceStore.getState().setTheme('dark');
    expect(useAppearanceStore.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('setTheme("system") resolves via matchMedia', () => {
    useAppearanceStore.getState().setTheme('system');
    expect(useAppearanceStore.getState().theme).toBe('system');
    expect(['light', 'dark']).toContain(document.documentElement.dataset.theme);
  });

  it('setFontSize updates state + CSS variable', () => {
    useAppearanceStore.getState().setFontSize(20);
    expect(useAppearanceStore.getState().fontSize).toBe(20);
    expect(document.documentElement.style.getPropertyValue('--ui-font-size')).toBe('20px');
  });

  it('setFontFamily updates state + CSS variable', () => {
    useAppearanceStore.getState().setFontFamily('Inter');
    expect(useAppearanceStore.getState().fontFamily).toBe('Inter');
    expect(document.documentElement.style.getPropertyValue('--font-ui')).toBe("'Inter', sans-serif");
  });

  it('setVaultName updates state', () => {
    useAppearanceStore.getState().setVaultName('custom');
    expect(useAppearanceStore.getState().vaultName).toBe('custom');
  });

  it('setShowAiPanel updates state and persists', () => {
    const setSpy = vi.spyOn(storageClient, 'set');
    useAppearanceStore.getState().setShowAiPanel(false);
    expect(useAppearanceStore.getState().showAiPanel).toBe(false);
    vi.advanceTimersByTime(400);
    expect(setSpy).toHaveBeenCalled();
    const payload = setSpy.mock.calls[setSpy.mock.calls.length - 1][1] as Record<string, unknown>;
    expect(payload.showAiPanel).toBe(false);
    setSpy.mockRestore();
  });

  it('setEnableSessionsPanel updates state and persists', () => {
    const setSpy = vi.spyOn(storageClient, 'set');
    useAppearanceStore.getState().setEnableSessionsPanel(false);
    expect(useAppearanceStore.getState().enableSessionsPanel).toBe(false);
    vi.advanceTimersByTime(400);
    expect(setSpy).toHaveBeenCalled();
    const payload = setSpy.mock.calls[setSpy.mock.calls.length - 1][1] as Record<string, unknown>;
    expect(payload.enableSessionsPanel).toBe(false);
    setSpy.mockRestore();
  });

  it('enableKnowledgePanel defaults to true', () => {
    expect(useAppearanceStore.getState().enableKnowledgePanel).toBe(true);
  });

  it('setEnableKnowledgePanel updates state and persists', () => {
    const setSpy = vi.spyOn(storageClient, 'set');
    useAppearanceStore.getState().setEnableKnowledgePanel(false);
    expect(useAppearanceStore.getState().enableKnowledgePanel).toBe(false);
    vi.advanceTimersByTime(400);
    expect(setSpy).toHaveBeenCalled();
    const payload = setSpy.mock.calls[setSpy.mock.calls.length - 1][1] as Record<string, unknown>;
    expect(payload.enableKnowledgePanel).toBe(false);
    setSpy.mockRestore();
  });
});

describe('useAppearanceStore.hydrate', () => {
  beforeEach(resetAppearanceDefaults);

  it('applies scalar fields from the blob', () => {
    useAppearanceStore.getState().hydrate({
      theme: 'dark',
      fontFamily: 'Inter',
      fontSize: 18,
      vaultName: 'hydrated',
      linkOpenMode: 'internal',
      showStatusBar: false,
    });
    const s = useAppearanceStore.getState();
    expect(s.theme).toBe('dark');
    expect(s.fontFamily).toBe('Inter');
    expect(s.fontSize).toBe(18);
    expect(s.vaultName).toBe('hydrated');
    expect(s.linkOpenMode).toBe('internal');
    expect(s.showStatusBar).toBe(false);
  });

  it('keeps a saved exclude list verbatim — deleted rules do not come back', () => {
    useAppearanceStore.getState().hydrate({ excludePatterns: 'node_modules' });
    expect(useAppearanceStore.getState().excludePatterns).toBe('node_modules');
  });

  it('keeps a per-vault deletion verbatim on hydrate', () => {
    useAppearanceStore.getState().hydrate({
      excludePatternsByVault: { v1: 'node_modules' },
      excludePatternsVaultId: 'v1',
    });
    expect(useAppearanceStore.getState().excludePatterns).toBe('node_modules');
  });

  it('applies theme + font side effects', () => {
    useAppearanceStore.getState().hydrate({ theme: 'dark', fontFamily: 'Inter', fontSize: 22 });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--font-ui')).toBe("'Inter', sans-serif");
    expect(document.documentElement.style.getPropertyValue('--ui-font-size')).toBe('22px');
  });

  it('applies enableSessionsPanel from the blob', () => {
    useAppearanceStore.getState().hydrate({ enableSessionsPanel: false });
    expect(useAppearanceStore.getState().enableSessionsPanel).toBe(false);
  });

  it('applies enableKnowledgePanel from the blob', () => {
    useAppearanceStore.getState().hydrate({ enableKnowledgePanel: false });
    expect(useAppearanceStore.getState().enableKnowledgePanel).toBe(false);
  });

  it('missing fields keep defaults', () => {
    useAppearanceStore.getState().hydrate({ theme: 'light' });
    expect(useAppearanceStore.getState().fontSize).toBe(14);
  });
});

describe('excludePatterns scope', () => {
  const DEFAULT_LIST =
    'node_modules\n.git\n.DS_Store\ndist\n.next\n.folyn-tmp\n__reports__\n__attachments__\n__study__';

  beforeEach(resetAppearanceDefaults);

  it('keeps a deletion when switching away and back', () => {
    const store = useAppearanceStore.getState();
    store.applyVaultScope('v1');
    store.setExcludePatterns('node_modules');
    store.applyVaultScope('v2');
    expect(useAppearanceStore.getState().excludePatterns).toBe(DEFAULT_LIST);
    useAppearanceStore.getState().applyVaultScope('v1');
    expect(useAppearanceStore.getState().excludePatterns).toBe('node_modules');
  });

  it('carries edits made before a vault is active into the first scope', () => {
    useAppearanceStore.setState({ excludePatterns: 'custom', excludePatternsVaultId: null, excludePatternsByVault: {} });
    useAppearanceStore.getState().applyVaultScope('v1');
    expect(useAppearanceStore.getState().excludePatterns).toBe('custom');
  });

  it('does not leak one vault\'s list into a new vault', () => {
    const store = useAppearanceStore.getState();
    store.applyVaultScope('v1');
    store.setExcludePatterns('only-this');
    store.applyVaultScope('v2');
    expect(useAppearanceStore.getState().excludePatterns).toBe(DEFAULT_LIST);
  });
});

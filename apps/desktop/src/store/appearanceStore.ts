import { create } from 'zustand';
import { registerPersistSlice } from './settingsPersistence';
import type { CodeThemeId } from '@/editor/codeThemes';

// ponytail: appearanceStore owns Theme/LinkOpenMode type ownership and
// backfillBuiltinExcludePatterns (PR2 migrated from legacy settingsStore).

export type Theme = 'light' | 'dark' | 'system';
export type LinkOpenMode = 'external' | 'internal';

export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 28;

export const MD_PREVIEW_ZOOM_MIN = 0.5;
export const MD_PREVIEW_ZOOM_MAX = 3;

export function clampMdPreviewZoom(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.min(MD_PREVIEW_ZOOM_MAX, Math.max(MD_PREVIEW_ZOOM_MIN, v));
}

export function clampFontSize(v: number): number {
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, v));
}

/** Built-in managed dirs that should always be hidden from the file panel. */
const BUILTIN_EXCLUDE_DIRS = [
  '__reports__',
  '__attachments__',
  '__study__',
];

const DEFAULT_EXCLUDE_PATTERNS =
  'node_modules\n.git\n.DS_Store\ndist\n.next\n.folyn-tmp\n__reports__\n__attachments__\n__study__';

export const PERSIST_KEYS_APPEARANCE = [
  'theme',
  'codeTheme',
  'fontFamily',
  'fontSize',
  'lineHeight',
  'showAiPanel',
  'showStatusBar',
  'showHiddenFiles',
  // ponytail: translation page flag. Default true so the ActivityBar icon
  // shows on first launch; user can hide it from Extensions settings.
  'enableTranslationPanel',
  'enableActivityPanel',
  'enableSessionsPanel',
  'enableKnowledgePanel',
  'excludePatterns',
  'excludePatternsByVault',
  'excludePatternsVaultId',
  'linkOpenMode',
  'vaultName',
  'showTrayIcon',
  'mdPreviewZoom',
  'activityBarOrder',
] as const;

export interface AppearanceState {
  theme: Theme;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  showAiPanel: boolean;
  showStatusBar: boolean;
  showHiddenFiles: boolean;
  enableTranslationPanel: boolean;
  enableActivityPanel: boolean;
  enableSessionsPanel: boolean;
  enableKnowledgePanel: boolean;
  /** Effective patterns for the vault currently in scope (what the file
   *  tree, git panel and settings rows read). */
  excludePatterns: string;
  /** Per-vault overrides, keyed by vault id. A vault with no entry falls
   *  back to DEFAULT_EXCLUDE_PATTERNS. */
  excludePatternsByVault: Record<string, string>;
  /** Which vault the effective `excludePatterns` belongs to; null before the
   *  first vault activation. */
  excludePatternsVaultId: string | null;
  linkOpenMode: LinkOpenMode;
  vaultName: string;
  showTrayIcon: boolean;
  /** Markdown visual zoom — shared by the reading and live views. 1 = 100%. */
  mdPreviewZoom: number;
  /** Persisted order of reorderable Activity Bar entries (see ActivityBar). */
  activityBarOrder: string[];

  setTheme: (theme: Theme) => void;
  codeTheme: CodeThemeId;
  setCodeTheme: (id: CodeThemeId) => void;
  toggleTheme: () => void;
  setFontFamily: (family: string) => void;
  setFontSize: (size: number) => void;
  setLineHeight: (height: number) => void;
  setShowAiPanel: (v: boolean) => void;
  setShowStatusBar: (v: boolean) => void;
  setShowHiddenFiles: (v: boolean) => void;
  setEnableTranslationPanel: (v: boolean) => void;
  setEnableActivityPanel: (v: boolean) => void;
  setEnableSessionsPanel: (v: boolean) => void;
  setEnableKnowledgePanel: (v: boolean) => void;
  setExcludePatterns: (v: string) => void;
  /** Point the effective patterns at this vault, saving the previous
   *  vault's edits into the per-vault map first. Called on vault activation. */
  applyVaultScope: (vaultId: string) => void;
  setLinkOpenMode: (v: LinkOpenMode) => void;
  setVaultName: (name: string) => void;
  setShowTrayIcon: (v: boolean) => void;
  setMdPreviewZoom: (v: number) => void;
  setActivityBarOrder: (order: string[]) => void;

  /** Load this store's slice from the persisted `settings:all` blob. */
  hydrate: (blob: Record<string, unknown>) => void;
}

export const useAppearanceStore = create<AppearanceState>((set, get) => ({
  theme: 'light',
  codeTheme: 'auto',
  fontFamily: 'Sora',
  fontSize: 14,
  lineHeight: 1.7,
  showAiPanel: false,
  showStatusBar: true,
  showHiddenFiles: true,
  enableTranslationPanel: true,
  enableActivityPanel: true,
  enableSessionsPanel: true,
  enableKnowledgePanel: true,
  excludePatterns: DEFAULT_EXCLUDE_PATTERNS,
  excludePatternsByVault: {},
  excludePatternsVaultId: null,
  linkOpenMode: 'external' as LinkOpenMode,
  vaultName: 'my-vault',
  showTrayIcon: false,
  mdPreviewZoom: 1,
  activityBarOrder: [],

  setTheme: (theme) => {
    const actual = theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : theme;
    document.documentElement.dataset.theme = actual;
    set({ theme });
    persist();
  },

  toggleTheme: () => {
    set((state) => {
      const newTheme = state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = newTheme;
      return { theme: newTheme };
    });
    persist();
  },

  setCodeTheme: (id) => {
    document.documentElement.dataset.codeTheme = id;
    set({ codeTheme: id });
    persist();
  },

  setFontFamily: (family) => {
    document.documentElement.style.setProperty('--font-ui', `'${family}', sans-serif`);
    set({ fontFamily: family });
    persist();
  },

  setFontSize: (size) => {
    const clamped = clampFontSize(size);
    document.documentElement.style.setProperty('--ui-font-size', `${clamped}px`);
    set({ fontSize: clamped });
    persist();
  },

  setLineHeight: (height) => {
    set({ lineHeight: height });
    persist();
  },

  setShowAiPanel: (v) => { set({ showAiPanel: v }); persist(); },
  setShowStatusBar: (v) => { set({ showStatusBar: v }); persist(); },
  setShowHiddenFiles: (v) => { set({ showHiddenFiles: v }); persist(); },
  setEnableTranslationPanel: (v) => { set({ enableTranslationPanel: v }); persist(); },
  setEnableActivityPanel: (v) => { set({ enableActivityPanel: v }); persist(); },
  setEnableSessionsPanel: (v) => { set({ enableSessionsPanel: v }); persist(); },
  setEnableKnowledgePanel: (v) => { set({ enableKnowledgePanel: v }); persist(); },
  setExcludePatterns: (v) => {
    const { excludePatternsVaultId, excludePatternsByVault } = get();
    set({
      excludePatterns: v,
      excludePatternsByVault: excludePatternsVaultId
        ? { ...excludePatternsByVault, [excludePatternsVaultId]: v }
        : excludePatternsByVault,
    });
    persist();
  },
  applyVaultScope: (vaultId) => {
    const { excludePatternsVaultId, excludePatternsByVault, excludePatterns } = get();
    if (excludePatternsVaultId === vaultId) return;
    const scoped = { ...excludePatternsByVault };
    // Stash the outgoing vault's edits before switching scope.
    if (excludePatternsVaultId) scoped[excludePatternsVaultId] = excludePatterns;
    // Edits made before any vault was active belong to the first vault that
    // activates, not to the factory list.
    const seeded = excludePatternsVaultId === null ? excludePatterns : undefined;
    set({
      excludePatternsVaultId: vaultId,
      excludePatternsByVault: scoped,
      excludePatterns: scoped[vaultId] ?? seeded ?? DEFAULT_EXCLUDE_PATTERNS,
    });
    persist();
  },
  setLinkOpenMode: (v) => { set({ linkOpenMode: v }); persist(); },
  setVaultName: (name) => { set({ vaultName: name }); persist(); },
  setShowTrayIcon: (v) => { set({ showTrayIcon: v }); persist(); },
  setMdPreviewZoom: (v) => { set({ mdPreviewZoom: clampMdPreviewZoom(v) }); persist(); },
  setActivityBarOrder: (order) => { set({ activityBarOrder: order }); persist(); },

  hydrate: (blob) => {
    const patch: Partial<AppearanceState> = {};
    if (blob.theme !== undefined) patch.theme = blob.theme as Theme;
    if (blob.codeTheme !== undefined) patch.codeTheme = blob.codeTheme as CodeThemeId;
    if (blob.fontFamily !== undefined) patch.fontFamily = blob.fontFamily as string;
    if (typeof blob.fontSize === 'number' && Number.isFinite(blob.fontSize)) patch.fontSize = clampFontSize(blob.fontSize);
    if (blob.lineHeight !== undefined) patch.lineHeight = blob.lineHeight as number;
    if (blob.showAiPanel !== undefined) patch.showAiPanel = blob.showAiPanel as boolean;
    if (blob.showStatusBar !== undefined) patch.showStatusBar = blob.showStatusBar as boolean;
    if (blob.showHiddenFiles !== undefined) patch.showHiddenFiles = blob.showHiddenFiles as boolean;
    if (blob.enableTranslationPanel !== undefined) patch.enableTranslationPanel = blob.enableTranslationPanel as boolean;
    if (blob.enableActivityPanel !== undefined) patch.enableActivityPanel = blob.enableActivityPanel as boolean;
    if (blob.enableSessionsPanel !== undefined) patch.enableSessionsPanel = blob.enableSessionsPanel as boolean;
    if (blob.enableKnowledgePanel !== undefined) patch.enableKnowledgePanel = blob.enableKnowledgePanel as boolean;
    if (blob.linkOpenMode !== undefined) patch.linkOpenMode = blob.linkOpenMode as LinkOpenMode;
    if (blob.vaultName !== undefined) patch.vaultName = blob.vaultName as string;
    if (blob.showTrayIcon !== undefined) patch.showTrayIcon = blob.showTrayIcon as boolean;
    if (typeof blob.mdPreviewZoom === 'number' && Number.isFinite(blob.mdPreviewZoom)) patch.mdPreviewZoom = clampMdPreviewZoom(blob.mdPreviewZoom);
    if (Array.isArray(blob.activityBarOrder)) {
      patch.activityBarOrder = blob.activityBarOrder.filter((id): id is string => typeof id === 'string');
    }
    if (blob.excludePatternsByVault && typeof blob.excludePatternsByVault === 'object') {
      const raw = blob.excludePatternsByVault as Record<string, unknown>;
      const scoped: Record<string, string> = {};
      for (const [id, value] of Object.entries(raw)) {
        // Saved lists are honoured verbatim: re-adding built-in dirs here is
        // what made a deleted filter rule reappear on the next launch.
        if (typeof value === 'string') scoped[id] = value;
      }
      patch.excludePatternsByVault = scoped;
    }
    if (typeof blob.excludePatternsVaultId === 'string') {
      patch.excludePatternsVaultId = blob.excludePatternsVaultId;
      const map = patch.excludePatternsByVault ?? get().excludePatternsByVault;
      const scopedValue = map[blob.excludePatternsVaultId];
      if (scopedValue !== undefined) patch.excludePatterns = scopedValue;
    } else if (blob.excludePatterns !== undefined) {
      // No per-vault map yet (pre-scope settings files): keep the saved list
      // verbatim as the effective default until a vault activates.
      patch.excludePatterns = blob.excludePatterns as string;
    }
    if (Object.keys(patch).length > 0) {
      set(patch);
      // Apply theme + font side-effects to match the legacy hydrate path.
      const theme = patch.theme ?? get().theme;
      const actual = theme === 'system'
        ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : theme;
      document.documentElement.dataset.theme = actual;
      const codeTheme = patch.codeTheme ?? get().codeTheme;
      document.documentElement.dataset.codeTheme = codeTheme;
      const fontFamily = patch.fontFamily ?? get().fontFamily;
      document.documentElement.style.setProperty('--font-ui', `'${fontFamily}', sans-serif`);
      const fontSize = patch.fontSize ?? get().fontSize;
      document.documentElement.style.setProperty('--ui-font-size', `${fontSize}px`);
    }
  },
}));

// Re-exported for the persistence loader / future consumers (vaultStore seeds
// .gitignore with the same managed dirs).
export { BUILTIN_EXCLUDE_DIRS };

const persist = registerPersistSlice({
  name: 'appearance',
  keys: PERSIST_KEYS_APPEARANCE,
  getState: () => useAppearanceStore.getState() as unknown as Record<string, unknown>,
  hydrate: (blob) => useAppearanceStore.getState().hydrate(blob),
});

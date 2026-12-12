import { create } from 'zustand';
import { registerPersistSlice } from './settingsPersistence';
import { isMacPlatform } from '@/utils/shellSidecar';
import { isTauri } from '@/utils/platform';

// ponytail: prefsStore owns ShortcutItem / DEFAULT_SHORTCUTS /
// backfillDefaultShortcuts (PR2 migrated from legacy settingsStore).

export interface ShortcutItem {
  id: string;
  name: string;
  keys: string[];
}

/**
 * Build the default shortcut list for a given primary modifier symbol.
 *
 * `primaryMod` is `⌘` (Command) on macOS and `Ctrl` on Windows/Linux.
 * Windows has no Command key, so a hardcoded `⌘` default would render a
 * meaningless glyph in the settings UI and emit an invalid `Cmd+…`
 * accelerator to the OS-global shortcut layer (Windows uses `Ctrl`/`Super`).
 * Kept pure so tests can assert both platform shapes deterministically.
 */
export function buildDefaultShortcuts(primaryMod: '⌘' | 'Ctrl'): ShortcutItem[] {
  return [
    { id: 'save', name: '保存文档', keys: [primaryMod, 'S'] },
    { id: 'bold', name: '加粗', keys: [primaryMod, 'B'] },
    { id: 'italic', name: '斜体', keys: [primaryMod, 'I'] },
    { id: 'strikethrough', name: '删除线', keys: [primaryMod, 'Shift', 'S'] },
    { id: 'code', name: '行内代码', keys: [primaryMod, 'E'] },
    { id: 'link', name: '插入链接', keys: [primaryMod, 'K'] },
    // GLOBAL shortcut — registered with the OS via `pet_panel_set_shortcut` so
    // it fires even when Folyn is not focused. The other entries above are
    // in-editor keybindings (consumed by EditorView's keymap, never registered
    // with the OS). Only this entry needs an accelerator conversion + Rust
    // re-registration on rebind (see SettingsPage.tsx ShortcutEditor +
    // PetApp.tsx mount effect).
    { id: 'togglePetPanel', name: '唤起桌宠面板', keys: [primaryMod, 'Shift', 'Q'] },
    // DOCUMENT-level shortcut — handled in useGlobalShortcuts' keydown listener
    // (toggles editorViewStateStore.presentationMode). Rebindable: useGlobalShortcuts
    // reads this entry from prefsStore at match time. Not OS-registered.
    { id: 'presentationMode', name: '演示模式', keys: [primaryMod, 'Shift', 'F5'] },
    // DOCUMENT-level shortcut — handled in useGlobalShortcuts' keydown listener
    // (steps the active file through its provider's view modes).
    // Rebindable: read from prefsStore at match time. Not OS-registered.
    { id: 'cycleViewMode', name: '切换视图模式', keys: [primaryMod, 'Shift', 'Space'] },
    // DOCUMENT-level shortcuts — handled in usePreviewZoom's keydown listener
    // (markdown reading + live view zoom). Rebindable: usePreviewZoom reads these
    // from prefsStore at match time. Not OS-registered.
    { id: 'previewZoomIn', name: '预览放大', keys: [primaryMod, '='] },
    { id: 'previewZoomOut', name: '预览缩小', keys: [primaryMod, '-'] },
    { id: 'previewZoomReset', name: '重置预览缩放', keys: [primaryMod, '0'] },
  ];
}

export const DEFAULT_SHORTCUTS: ShortcutItem[] = buildDefaultShortcuts(
  isMacPlatform() ? '⌘' : 'Ctrl',
);

/**
 * Map the other platform's modifier glyphs to this platform's equivalent so a
 * persisted shortcut written elsewhere (or by a pre-platform-aware build that
 * hardcoded `⌘` across all platforms) loads as a valid, bindable combo here.
 *
 *   ⌘  → Ctrl   (non-mac: Command has no key on Windows/Linux; Control is the
 *                platform-primary modifier, mirroring ⌘ on macOS)
 *   ⌥  → Alt    (non-mac: Option has no key on Windows/Linux; Alt is its twin)
 *   Win → ⌘     (mac: the logo key is Command)
 *
 * Without this, a `⌘`-prefixed default persisted by the old hardcoded build
 * renders a meaningless glyph in the settings UI and emits an unbindable
 * `Cmd+…` accelerator to the OS-global shortcut layer (Windows has no Command
 * key) — so the default togglePetPanel shortcut silently fails until the user
 * re-records it. Combos already valid on this platform pass through unchanged,
 * so platform-correct user customizations are preserved.
 */
function translateModifiers(keys: string[]): string[] {
  const map: Record<string, string> = isMacPlatform()
    ? { Win: '⌘' }
    : { '⌘': 'Ctrl', '⌥': 'Alt' };
  return keys.map((k) => map[k] ?? k);
}

/**
 * Backfill persisted `shortcuts` with any DEFAULT_SHORTCUTS entries that are
 * missing (by id) AND translate the other platform's modifier glyphs to this
 * platform's equivalent. Existing entries' customized non-modifier keys are
 * preserved — only missing ids are appended and only invalid modifier symbols
 * are translated. This runs at settings-load time so a user who persisted a
 * `shortcuts` array before a new default was added (e.g. `togglePetPanel`) sees
 * the new entry appear automatically without resetting their other rebindings,
 * and so a config persisted on another OS (or by a pre-platform-aware build
 * that hardcoded `⌘`) loads as bindable here. Mirrors the
 * template/backfill pattern.
 */
export function backfillDefaultShortcuts(saved: ShortcutItem[]): ShortcutItem[] {
  if (!Array.isArray(saved) || saved.length === 0) {
    return [...DEFAULT_SHORTCUTS];
  }
  const activeIds = new Set(DEFAULT_SHORTCUTS.map((shortcut) => shortcut.id));
  const translated = saved.filter((shortcut) => activeIds.has(shortcut.id))
    .map((shortcut) => ({ ...shortcut, keys: translateModifiers(shortcut.keys) }));
  const savedIds = new Set(translated.map((s) => s.id));
  const missing = DEFAULT_SHORTCUTS.filter((d) => !savedIds.has(d.id));
  if (missing.length === 0) return translated;
  return [...translated, ...missing];
}

export const PERSIST_KEYS_PREFS = [
  'fileTemplates',
  'deletedDefaultTemplates',
  'shortcuts',
  'disabledContainers',
] as const;

export interface PrefsState {
  fileTemplates: Record<string, string>;
  /** Built-in template keys the user deleted on purpose. Without this the
   *  hydrate backfill resurrects them on every launch, so deleting a default
   *  would be a lie. */
  deletedDefaultTemplates: string[];
  shortcuts: ShortcutItem[];
  /** Directive names the user has disabled in Settings → Containers. A
   *  disabled `:::name` won't render in the doc preview / slash menu / export
   *  (it renders as a plain element), and won't appear in the slash menu.
   *  The settings gallery still lists it so the user can re-enable. */
  disabledContainers: string[];

  setFileTemplates: (v: Record<string, string>) => void;
  /** Delete one template. Deleting a built-in also records a tombstone so the
   *  default does not come back on next launch. */
  removeFileTemplate: (ext: string) => void;
  /** Restore a template's content (undo) or its built-in default, clearing any
   *  tombstone for that key. */
  restoreFileTemplate: (ext: string, content?: string) => void;
  updateShortcut: (id: string, keys: string[]) => void;
  resetShortcuts: () => void;
  /** Restore a captured snapshot of the shortcut list (undo path). Re-registers
   *  the OS-global accelerator so the system state matches the UI. */
  replaceShortcuts: (items: ShortcutItem[]) => void;
  /** Toggle whether a container directive is enabled (name = directive).
   *  Idempotent: enabling an already-enabled directive is a no-op. */
  toggleContainerEnabled: (name: string) => void;

  /** Load this store's slice from the persisted `settings:all` blob. */
  hydrate: (blob: Record<string, unknown>) => void;
}

export const DEFAULT_FILE_TEMPLATES: Record<string, string> = {
  md: '# {{title}}\n\n',
  html: '<!DOCTYPE html>\n<html lang="zh">\n<head>\n  <meta charset="UTF-8">\n  <title>{{title}}</title>\n</head>\n<body>\n  \n</body>\n</html>',
  excalidraw: '{"type":"excalidraw","version":2,"elements":[],"appState":{"viewBackgroundColor":"#ffffff"}}',
  // Diagram formats — keys match the primary extension of the file-type
  // handlers (plantuml → puml, graphviz → gv) so the "new file" flow seeds
  // starter content for these types. A type an extension handles brings its
  // own (`contributes.fileTemplates`).
  puml: '@startuml\nAlice->Bob : Hello\nreturn ok\n@enduml',
  gv: 'digraph G {Hello->World}',
  mermaid: 'graph TD\n  A[开始] --> B{判断}\n  B -->|是| C[结果1]\n  B -->|否| D[结果2]',
  markmap: '# {{title}}\n## Child\n### Grandchild\n',
};

/**
 * Backfill persisted `fileTemplates` with any DEFAULT_FILE_TEMPLATES entries
 * that are missing (by extension key). Existing entries — including
 * user-customized content or intentionally cleared templates — are preserved;
 * only keys absent from the persisted map are added from the defaults. Runs
 * at settings-load time so a user who persisted `fileTemplates` before a new
 * default (e.g. `puml`/`gv`) was added sees the new entry appear
 * automatically without resetting their other templates. Mirrors the
 * `backfillDefaultShortcuts` pattern.
 */
export function backfillDefaultFileTemplates(
  saved: Record<string, string>,
  deleted: readonly string[] = [],
): Record<string, string> {
  const result = { ...(saved ?? {}) };
  for (const [ext, content] of Object.entries(DEFAULT_FILE_TEMPLATES)) {
    if (result[ext] === undefined && !deleted.includes(ext)) result[ext] = content;
  }
  return result;
}

/**
 * Push the OS-global shortcut (currently only `togglePetPanel`) back to the
 * system after a list-wide change. Without this, "restore defaults" would only
 * rewrite the store: the UI would show the default combo while the OS kept
 * the old binding until the next restart.
 */
function reRegisterGlobalShortcuts(items: ShortcutItem[]): void {
  if (!isTauri()) return;
  const global = items.find((s) => s.id === 'togglePetPanel');
  if (!global) return;
  void (async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const { keysToAccelerator } = await import('@/utils/shortcutAccelerator');
      await invoke('pet_panel_set_shortcut', { accelerator: keysToAccelerator(global.keys) });
    } catch (err) {
      console.warn('[prefs] failed to re-register global shortcut:', err);
    }
  })();
}

export const usePrefsStore = create<PrefsState>((set, get) => ({
  fileTemplates: { ...DEFAULT_FILE_TEMPLATES },
  deletedDefaultTemplates: [],
  shortcuts: [...DEFAULT_SHORTCUTS],
  disabledContainers: [],

  setFileTemplates: (v) => { set({ fileTemplates: v }); persist(); },

  removeFileTemplate: (ext) => {
    const { fileTemplates, deletedDefaultTemplates } = get();
    const next = { ...fileTemplates };
    delete next[ext];
    const isDefault = Object.hasOwn(DEFAULT_FILE_TEMPLATES, ext);
    set({
      fileTemplates: next,
      deletedDefaultTemplates: isDefault && !deletedDefaultTemplates.includes(ext)
        ? [...deletedDefaultTemplates, ext]
        : deletedDefaultTemplates,
    });
    persist();
  },

  restoreFileTemplate: (ext, content) => {
    const { fileTemplates, deletedDefaultTemplates } = get();
    const restored = content ?? DEFAULT_FILE_TEMPLATES[ext] ?? '';
    set({
      fileTemplates: { ...fileTemplates, [ext]: restored },
      deletedDefaultTemplates: deletedDefaultTemplates.filter((k) => k !== ext),
    });
    persist();
  },

  updateShortcut: (id, keys) => {
    set((state) => ({
      shortcuts: state.shortcuts.map((s) => (s.id === id ? { ...s, keys } : s)),
    }));
    persist();
  },

  resetShortcuts: () => {
    set({ shortcuts: [...DEFAULT_SHORTCUTS] });
    persist();
    reRegisterGlobalShortcuts(DEFAULT_SHORTCUTS);
  },

  replaceShortcuts: (items) => {
    set({ shortcuts: items });
    persist();
    reRegisterGlobalShortcuts(items);
  },

  toggleContainerEnabled: (name) => {
    set((state) => {
      const has = state.disabledContainers.includes(name);
      return {
        disabledContainers: has
          ? state.disabledContainers.filter((n) => n !== name)
          : [...state.disabledContainers, name],
      };
    });
    persist();
  },

  hydrate: (blob) => {
    const patch: Partial<PrefsState> = {};
    if (blob.fileTemplates !== undefined) {
      // Backfill: append any DEFAULT_FILE_TEMPLATES entry missing from the
      // persisted map. Existing entries (including user-customized or
      // intentionally cleared content) are preserved — only missing extension
      // keys are added from the defaults. Mirrors the backfillDefaultShortcuts
      // path.
      const deleted = Array.isArray(blob.deletedDefaultTemplates)
        ? (blob.deletedDefaultTemplates as unknown[]).filter((k): k is string => typeof k === 'string')
        : [];
      patch.deletedDefaultTemplates = deleted;
      patch.fileTemplates = backfillDefaultFileTemplates(
        blob.fileTemplates as Record<string, string>,
        deleted,
      );
    }
    if (blob.shortcuts !== undefined) {
      // Backfill: append any DEFAULT_SHORTCUTS entry whose id is missing from
      // the persisted array. Preserves user-customized keys on existing
      // entries — only missing ids are appended. Mirrors the legacy path.
      patch.shortcuts = backfillDefaultShortcuts(blob.shortcuts as ShortcutItem[]);
    }
    if (Array.isArray(blob.disabledContainers)) {
      // Persisted as a plain string[]; coerce defensively (drop non-strings).
      patch.disabledContainers = (blob.disabledContainers as unknown[])
        .filter((n): n is string => typeof n === 'string');
    }
    if (Object.keys(patch).length > 0) set(patch);
  },
}));

const persist = registerPersistSlice({
  name: 'prefs',
  keys: PERSIST_KEYS_PREFS,
  getState: () => usePrefsStore.getState() as unknown as Record<string, unknown>,
  hydrate: (blob) => usePrefsStore.getState().hydrate(blob),
});

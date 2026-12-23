import { create } from 'zustand';
import { registerPersistSlice } from './settingsPersistence';
import { clampFontSize } from './appearanceStore';

export type TablePasteMode = 'ask' | 'convert' | 'text';

/** Markdown reading-view column width. Three steps rather than a free
 *  number: the measure is a typographic choice, not a layout knob. */
export const READING_WIDTHS = ['compact', 'standard', 'relaxed'] as const;
export type ReadingWidth = (typeof READING_WIDTHS)[number];

export const PERSIST_KEYS_EDITOR_PREFS = [
  'editorFont',
  'editorFontSize',
  'tabSize',
  'wrapColumn',
  'showLineNumbers',
  'syntaxHighlight',
  'autoSave',
  'spellCheck',
  'tablePasteMode',
  'enableMarkdownLiveMode',
  'enableMarkdownSplitMode',
  'readingWidth',
] as const;

export interface EditorPrefsState {
  editorFont: string;
  editorFontSize: number;
  tabSize: number;
  wrapColumn: number;
  showLineNumbers: boolean;
  syntaxHighlight: boolean;
  autoSave: boolean;
  spellCheck: boolean;
  tablePasteMode: TablePasteMode;
  /** Show Markdown's single-column live editing mode. */
  enableMarkdownLiveMode: boolean;
  /** Show Markdown's side-by-side source + preview split mode. */
  enableMarkdownSplitMode: boolean;
  /** Text column width in the Markdown reading (preview-only) view. Split,
   *  live and presentation modes keep their own measure. */
  readingWidth: ReadingWidth;

  setEditorFont: (v: string) => void;
  setEditorFontSize: (v: number) => void;
  setTabSize: (v: number) => void;
  setWrapColumn: (v: number) => void;
  setShowLineNumbers: (v: boolean) => void;
  setSyntaxHighlight: (v: boolean) => void;
  setAutoSave: (v: boolean) => void;
  setSpellCheck: (v: boolean) => void;
  setTablePasteMode: (v: TablePasteMode) => void;
  setEnableMarkdownLiveMode: (v: boolean) => void;
  setEnableMarkdownSplitMode: (v: boolean) => void;
  setReadingWidth: (v: ReadingWidth) => void;

  /** Load this store's slice from the persisted `settings:all` blob. */
  hydrate: (blob: Record<string, unknown>) => void;
}

export const useEditorPrefsStore = create<EditorPrefsState>((set) => ({
  editorFont: 'DM Mono',
  editorFontSize: 13,
  tabSize: 4,
  wrapColumn: 80,
  showLineNumbers: true,
  syntaxHighlight: true,
  autoSave: true,
  spellCheck: false,
  tablePasteMode: 'ask',
  enableMarkdownLiveMode: true,
  enableMarkdownSplitMode: true,
  readingWidth: 'standard',

  setEditorFont: (v) => { set({ editorFont: v }); persist(); },
  setEditorFontSize: (v) => { const clamped = clampFontSize(v); set({ editorFontSize: clamped }); persist(); },
  setTabSize: (v) => { set({ tabSize: v }); persist(); },
  setWrapColumn: (v) => { set({ wrapColumn: v }); persist(); },
  setShowLineNumbers: (v) => { set({ showLineNumbers: v }); persist(); },
  setSyntaxHighlight: (v) => { set({ syntaxHighlight: v }); persist(); },
  setAutoSave: (v) => { set({ autoSave: v }); persist(); },
  setSpellCheck: (v) => { set({ spellCheck: v }); persist(); },
  setTablePasteMode: (v) => { set({ tablePasteMode: v }); persist(); },
  setEnableMarkdownLiveMode: (v) => { set({ enableMarkdownLiveMode: v }); persist(); },
  setEnableMarkdownSplitMode: (v) => { set({ enableMarkdownSplitMode: v }); persist(); },
  setReadingWidth: (v) => { set({ readingWidth: v }); persist(); },

  hydrate: (blob) => {
    const patch: Partial<EditorPrefsState> = {};
    if (blob.editorFont !== undefined) patch.editorFont = blob.editorFont as string;
    if (typeof blob.editorFontSize === 'number' && Number.isFinite(blob.editorFontSize)) patch.editorFontSize = clampFontSize(blob.editorFontSize);
    if (blob.tabSize !== undefined) patch.tabSize = blob.tabSize as number;
    if (blob.wrapColumn !== undefined) patch.wrapColumn = blob.wrapColumn as number;
    if (blob.showLineNumbers !== undefined) patch.showLineNumbers = blob.showLineNumbers as boolean;
    if (blob.syntaxHighlight !== undefined) patch.syntaxHighlight = blob.syntaxHighlight as boolean;
    if (blob.autoSave !== undefined) patch.autoSave = blob.autoSave as boolean;
    if (blob.spellCheck !== undefined) patch.spellCheck = blob.spellCheck as boolean;
    if (blob.tablePasteMode !== undefined) patch.tablePasteMode = blob.tablePasteMode as TablePasteMode;
    if (blob.enableMarkdownLiveMode !== undefined) patch.enableMarkdownLiveMode = blob.enableMarkdownLiveMode as boolean;
    if (blob.enableMarkdownSplitMode !== undefined) patch.enableMarkdownSplitMode = blob.enableMarkdownSplitMode as boolean;
    if (READING_WIDTHS.includes(blob.readingWidth as ReadingWidth)) patch.readingWidth = blob.readingWidth as ReadingWidth;
    if (Object.keys(patch).length > 0) set(patch);
  },
}));

const persist = registerPersistSlice({
  name: 'editorPrefs',
  keys: PERSIST_KEYS_EDITOR_PREFS,
  getState: () => useEditorPrefsStore.getState() as unknown as Record<string, unknown>,
  hydrate: (blob) => useEditorPrefsStore.getState().hydrate(blob),
});

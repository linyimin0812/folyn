import { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import { EditorState, Compartment, StateEffect, StateField, RangeSetBuilder } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  tooltips,
  Decoration,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, selectAll } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { nginxConfLanguage } from './nginxConfLanguage';
import {
  bracketMatching,
  foldGutter,
  indentOnInput,
  indentUnit,
  LanguageDescription,
  LanguageSupport,
  syntaxTree,
} from '@codemirror/language';
import { folynHighlighting } from './highlightStyle';
import { editorFontStack } from './fontStack';
import { registerBuiltinCodeContributions } from '@/services/registerBuiltinCodeContributions';
import { listEditorLanguages } from '@/services/extension-host/editorLanguageAdapter';
import { extractImgSrcFromHtml } from '@/services/clipboardFiles';
import { detectMarkdownTable, markdownTableToMarkdown, detectTsvTable, tsvTableToMarkdown, detectCsvTable, csvTableToMarkdown } from '@folyn/markdown-table';
import { TableConvertDialog, type TableConvertChoice } from '@/components/editor/TableConvertDialog';
import { useEditorPrefsStore } from '@/store/editorPrefsStore';
import { debounce } from '@/utils/debounce';
registerBuiltinCodeContributions();

// ponytail: build markdown codeLanguages at module load. Reads the editorLanguageRegistry
// (mermaid builtin + any extension-registered languages loaded before this module) and falls
// ponytail: lezer-markdown block node names — the blocks remark stamps with
// data-source-line. The deepest one containing the cursor is the anchor the
// preview's cursor-sync targets; nodes outside the set walk up, Document →
// no anchor (blank line / non-markdown) → offset 0.
const MD_BLOCK_NODES = new Set([
  'Paragraph', 'ATXHeading1', 'ATXHeading2', 'ATXHeading3', 'ATXHeading4',
  'ATXHeading5', 'ATXHeading6', 'SetextHeading1', 'SetextHeading2',
  'FencedCode', 'CodeBlock', 'BulletList', 'OrderedList', 'ListItem',
  'Blockquote', 'HTMLBlock', 'HorizontalRule', 'Table', 'LinkReference',
]);

// back to @codemirror/language-data. Open editors do NOT live-migrate on later extension load —
// MVP; affects newly-opened editors only.
function buildCodeLanguages(): LanguageDescription[] {
  const registryDescs = listEditorLanguages().map((entry) =>
    LanguageDescription.of({
      name: entry.canonical,
      alias: entry.aliases,
      // Extensions come from the same registry that drives markdown code
      // fences, so standalone files (.puml/.pu/.dot/.gv/...) get the same
      // CodeMirror highlighting as ```plantuml / ```dot blocks.
      extensions: entry.extensions,
      load: async () => entry.factory() as LanguageSupport,
    }),
  );
  // Any *.conf opens as Nginx (language-data only matches nginx.conf by
  // filename regex — conf.d/xxx.conf would otherwise be plain text).
  const confDesc = nginxConfLanguage();
  return [...registryDescs, ...(confDesc ? [confDesc] : []), ...languages];
}
const codeLanguages = buildCodeLanguages();
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { lintKeymap, linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { useEditorStore } from '@/store/editorStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { getHandlerByExtension } from '@/components/file-types/registry';
import { usePrefsStore, type ShortcutItem } from '@/store/prefsStore';
import { usePreviewZoom } from '@/components/file-types/markdown/usePreviewZoom';
import {
  computeSlashMenuState,
  type SlashMenuState,
} from './extensions/SlashCommandExtension';
import {
  codeBlockExtension,
  codeBlockMenuField,
  type CodeBlockMenuState,
} from './extensions/CodeBlockExtension';
import { createFilePreviewSrcCompletion, filePreviewSrcSearchBox } from './extensions/FilePreviewSrcExtension';
import { createMarkdownImageCompletion } from './extensions/MarkdownImageExtension';
import type { PathSource } from './extensions/pathCompletion';
import { orderedListExtension } from './extensions/OrderedListExtension';
import { inlineDiffExtension } from './extensions/InlineDiffExtension';
import { mathExtension } from './extensions/MarkdownMathExtension';
import { listEnterExtension } from './extensions/ListEnterExtension';
import { listTabExtension } from './extensions/ListTabExtension';
import { markdownTableExtension } from './extensions/MarkdownTableExtension';
import { markdownLivePreviewExtension } from './extensions/MarkdownLivePreviewExtension';
import { commitMarkdownLiveTableCell, markdownLiveTableExtension } from './extensions/MarkdownLiveTableExtension';
import { markdownLiveBlocksExtension } from './extensions/MarkdownLiveBlocksExtension';
import { hasMarkdownLiveSource, markdownLiveSourceExtension, setMarkdownLiveSource } from './extensions/markdownLiveSource';
import { revealRangeForSource } from './extensions/markdownLiveSourceReveal';
import { escExitExtension } from './extensions/EscExitExtension';
import { headingFoldExtension } from './extensions/headingFoldExtension';
import { json as jsonLanguage } from '@codemirror/lang-json';

/** JSON linter: validates JSON syntax and highlights only the error line */
function jsonLintSource(view: EditorView): Diagnostic[] {
  const content = view.state.doc.toString();
  if (!content.trim()) return [];
  try {
    JSON.parse(content);
    return [];
  } catch (err) {
    const message = err instanceof SyntaxError ? err.message : 'Invalid JSON';
    // Try to extract position from error message (e.g. "at position 42")
    const posMatch = message.match(/position\s+(\d+)/i);
    let errorPos = 0;
    if (posMatch) {
      errorPos = Math.min(parseInt(posMatch[1], 10), content.length);
    } else {
      // Fallback: try to extract line number (e.g. "line 5 column 3")
      const lineMatch = message.match(/line\s+(\d+)/i);
      if (lineMatch) {
        const lineNum = Math.min(parseInt(lineMatch[1], 10), view.state.doc.lines);
        errorPos = view.state.doc.line(lineNum).from;
      }
    }
    // Always highlight only the single error line
    const errorLine = view.state.doc.lineAt(errorPos);
    return [{ from: errorLine.from, to: errorLine.to, message, severity: 'error' }];
  }
}

/** Convert display key symbols (⌘, Ctrl, ⌥, Alt, Win, Shift) to CodeMirror key format (Mod-s, Ctrl-b, …) */
function shortcutToCmKey(keys: string[]): string {
  const modMap: Record<string, string> = {
    '⌘': 'Mod',   // macOS Command → platform primary (Cmd on mac, Ctrl elsewhere)
    Ctrl: 'Ctrl', // explicit Control key on both platforms
    '⌥': 'Alt',   // macOS Option
    Alt: 'Alt',   // Windows/Linux Alt
    Win: 'Meta',  // Windows logo key → CodeMirror Meta
    Shift: 'Shift',
  };
  const mods: string[] = [];
  let mainKey = '';
  for (const k of keys) {
    if (modMap[k]) {
      mods.push(modMap[k]);
    } else {
      mainKey = k.toLowerCase();
    }
  }
  return [...mods, mainKey].join('-');
}

/** Build CodeMirror keymap entries from shortcut settings */
function buildMarkdownKeymap(
  shortcuts: ShortcutItem[],
  onSaveRef: React.MutableRefObject<(() => void) | undefined>,
): { key: string; run: (v: EditorView) => boolean }[] {
  const actionMap: Record<string, (v: EditorView) => boolean> = {
    save: () => { onSaveRef.current?.(); return true; },
    bold: (v) => {
      const { from, to } = v.state.selection.main;
      const sel = v.state.sliceDoc(from, to) || '文本';
      v.dispatch({ changes: { from, to, insert: `**${sel}**` }, selection: { anchor: from + 2, head: from + 2 + sel.length } });
      return true;
    },
    italic: (v) => {
      const { from, to } = v.state.selection.main;
      const sel = v.state.sliceDoc(from, to) || '文本';
      v.dispatch({ changes: { from, to, insert: `*${sel}*` }, selection: { anchor: from + 1, head: from + 1 + sel.length } });
      return true;
    },
    strikethrough: (v) => {
      const { from, to } = v.state.selection.main;
      const sel = v.state.sliceDoc(from, to) || '文本';
      v.dispatch({ changes: { from, to, insert: `~~${sel}~~` }, selection: { anchor: from + 2, head: from + 2 + sel.length } });
      return true;
    },
    code: (v) => {
      const { from, to } = v.state.selection.main;
      const sel = v.state.sliceDoc(from, to) || '代码';
      v.dispatch({ changes: { from, to, insert: `\`${sel}\`` }, selection: { anchor: from + 1, head: from + 1 + sel.length } });
      return true;
    },
    link: (v) => {
      const { from, to } = v.state.selection.main;
      const sel = v.state.sliceDoc(from, to) || '链接文本';
      v.dispatch({
        changes: { from, to, insert: `[${sel}](url)` },
        selection: { anchor: from + sel.length + 3, head: from + sel.length + 6 },
        // The selected placeholder is hidden link-destination source, not
        // visible label text; live mode must reveal it for typing.
        userEvent: 'input.format',
      });
      return true;
    },
  };

  return shortcuts
    .filter((s) => actionMap[s.id])
    .map((s) => ({ key: shortcutToCmKey(s.keys), run: actionMap[s.id] }));
}

/** Word count for the status bar. Pure helper shared by the mount/tab-switch
 *  effects (immediate) and the debounced doc-change flush (see
 *  WORD_COUNT_DEBOUNCE_MS) — the same computed value in every path. */
function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Trailing debounce for the status-bar word count: full-doc toString +
 *  regex split is ~57ms/5MB, far too slow to run on every keystroke. The
 *  count is a display stat — recomputing it 500ms after the last doc change
 *  is imperceptible. */
const WORD_COUNT_DEBOUNCE_MS = 500;

// ── ⌘F match highlighting (FindBar mirror) ──────────────────────────────
// The FindBar (WorkArea level) reports its source-text matches; they are
// mirrored into the editor as mark decorations: every match tinted
// (.cm-findMatch), the current one stronger (.cm-findMatch-current). Props
// → effect → transaction (setFindMarksEffect) — decorations are state, so
// doc edits map them through changes (marks on edited-away text drop out
// when their range collapses).
interface FindMarkSpec {
  line: number;
  colStart: number;
  colEnd: number;
  current: boolean;
}

const setFindMarksEffect = StateEffect.define<FindMarkSpec[]>();

const findMarksField = StateField.define<DecorationSet>({
  create() { return Decoration.none; },
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setFindMarksEffect)) {
        if (e.value.length === 0) return Decoration.none;
        const b = new RangeSetBuilder<Decoration>();
        // Positions resolve against the CURRENT doc (effect payloads carry
        // source line/col, the dispatch happens after the doc is known);
        // out-of-range entries (content changed since the match) are
        // clamped/dropped so the transaction can never throw.
        const ranges: Array<{ from: number; to: number; deco: Decoration }> = [];
        for (const m of e.value) {
          if (m.line < 1 || m.line > tr.state.doc.lines) continue;
          const li = tr.state.doc.line(m.line);
          const from = li.from + Math.min(m.colStart, li.length);
          const to = li.from + Math.min(m.colEnd, li.length);
          if (to <= from) continue;
          ranges.push({ from, to, deco: Decoration.mark({ class: m.current ? 'cm-findMatch-current' : 'cm-findMatch' }) });
        }
        ranges.sort((a, b2) => a.from - b2.from || a.to - b2.to);
        for (const r of ranges) b.add(r.from, r.to, r.deco);
        return b.finish();
      }
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export interface FolynEditorHandle {
  getView: () => EditorView | null;
  getScrollDOM: () => HTMLElement | null;
  replaceContent: (content: string) => void;
  /** Waits for any active input-method composition before committing a draft. */
  commitPendingEdit?: () => boolean | Promise<boolean>;
  /** Reveal raw source for a navigation target hidden inside a rendered live
   *  block (table, fence, container, image or formula). Ordinary selection
   *  never calls this — only FindBar/navigation jumps do. */
  revealLiveSource?: (from: number, to: number) => boolean;
}

interface FolynEditorProps {
  initialContent?: string;
  filePath?: string;
  tabId?: string;
  markdownLive?: boolean;
  active?: boolean;
  /** Initial cursor line (1-based) to restore on mount */
  initialCursorLine?: number;
  /** Initial cursor column (1-based) to restore on mount */
  initialCursorCol?: number;
  /** Initial editor scroll top (px) to restore on mount — preserves the
   *  exact viewport across tab switches + restart, not just cursorLine's
   *  scrollIntoView center. */
  initialScrollTop?: number;
  onChange?: (content: string) => void;
  onSlashMenuChange?: (state: SlashMenuState) => void;
  onCodeBlockMenuChange?: (state: CodeBlockMenuState) => void;
  onSave?: () => void;
  onImagePaste?: (file: File, previewUrl: string) => void;
  /** ponytail: false = this editor lives outside the files-panel tab system
   *  (e.g. the knowledge page editor): its viewport scroll must NOT be
   *  persisted onto the files panel's active tab — that would clobber the
   *  tab's saved scroll top and restore it wrong on the next tab switch. */
  persistTabScroll?: boolean;
  /** ponytail: read-only mode — `EditorState.readOnly.of(true)` blocks doc-modifying
   *  transactions but keeps the cursor + selection + scroll, so the version-history
   *  snapshot view can show real CodeMirror highlighting with full text selection. */
  readOnly?: boolean;
  /** Lists folders for a document that is not in the vault, so path
   *  completion (`![](…)`, file-preview `src`) suggests where it really lives. */
  pathSource?: PathSource;
  /** ⌘F match highlighting (FindBar mirror, see findMarksField above):
   *  null/[] clears. Positions are source line/col; out-of-range entries
   *  are dropped inside the field, never thrown. */
  findMarks?: FindMarkSpec[] | null;
}

function markdownPath(path: string): boolean {
  return !path || /\.(md|markdown|mdx|markmap)$/i.test(path);
}

function sourceLineBreak(content: string): string {
  return content.match(/\r\n|\r|\n/)?.[0] ?? '\n';
}

export const FolynEditor = forwardRef<FolynEditorHandle, FolynEditorProps>(
  function FolynEditor({ initialContent = '', filePath = '', tabId, markdownLive, active = true, initialCursorLine, initialCursorCol, initialScrollTop, onChange, onSlashMenuChange, onCodeBlockMenuChange, onSave, onImagePaste, readOnly, persistTabScroll = true, pathSource, findMarks }, ref) {
    const editorRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const pendingEditRef = useRef<{ commit: NonNullable<FolynEditorHandle['commitPendingEdit']>; cancel: () => void } | null>(null);
    const tabSizeCompartment = useRef(new Compartment());
    const markdownKeymapCompartment = useRef(new Compartment());
    const markdownLiveCompartment = useRef(new Compartment());
    const langCompartment = useRef(new Compartment());
    const lineBreakRef = useRef('\n');
    const activeRef = useRef(active);
    activeRef.current = active;
    const liveExtensions = useMemo(() => markdownLive && !readOnly ? [
      // Keep the insertion caret, but don't chase a drag with a blinking cursor.
      drawSelection({ drawRangeCursor: false }),
      markdownLiveSourceExtension,
      markdownLivePreviewExtension(filePath),
      markdownLiveTableExtension,
      markdownLiveBlocksExtension(filePath),
    ] : [drawSelection()], [filePath, markdownLive, readOnly]);
    // Live-mode zoom (PRD §12): the live view's scroll container is the CM
    // scroller (view.scrollDOM) — the counterpart of the reading pane's
    // `.prev-body`. Element STATE, not a ref: the scroller only exists after
    // the mount effect below creates the EditorView, and it is recreated when
    // the editor remounts (settings key change) — state re-runs the zoom
    // effect on both transitions.
    const [liveScrollEl, setLiveScrollEl] = useState<HTMLElement | null>(null);
    const setCursorPosition = useEditorViewStateStore((s) => s.setCursorPosition);
    const setWordCount = useEditorViewStateStore((s) => s.setWordCount);
    const setCursorViewportY = useEditorViewStateStore((s) => s.setCursorViewportY);
    const setEditorContentPadTop = useEditorViewStateStore((s) => s.setEditorContentPadTop);
    const setSyncTargetMeasure = useEditorViewStateStore((s) => s.setSyncTargetMeasure);
    const setHasSelection = useEditorViewStateStore((s) => s.setHasSelection);
    const editorFont = useEditorPrefsStore((s) => s.editorFont);
    const editorFontSize = useEditorPrefsStore((s) => s.editorFontSize);
    const showLineNumbers = useEditorPrefsStore((s) => s.showLineNumbers);
    const settingsTabSize = useEditorPrefsStore((s) => s.tabSize);
    const shortcuts = usePrefsStore((s) => s.shortcuts);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onSlashMenuChangeRef = useRef(onSlashMenuChange);
    onSlashMenuChangeRef.current = onSlashMenuChange;
    const onCodeBlockMenuChangeRef = useRef(onCodeBlockMenuChange);
    onCodeBlockMenuChangeRef.current = onCodeBlockMenuChange;
    const onSaveRef = useRef(onSave);
    onSaveRef.current = onSave;
    const onImagePasteRef = useRef(onImagePaste);
    onImagePasteRef.current = onImagePaste;
    const persistTabScrollRef = useRef(persistTabScroll);
    persistTabScrollRef.current = persistTabScroll;
    const pathSourceRef = useRef(pathSource);
    pathSourceRef.current = pathSource;
    // ⌘F mirror: push the FindBar's matches into the editor state as one
    // transaction per prop change (null/[] clears). Position clamping and
    // collapse-dropping live in the field, so stale matches after doc edits
    // simply fade instead of throwing.
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({ effects: setFindMarksEffect.of(findMarks ?? []) });
    }, [findMarks]);
    // ponytail: swapRef guards handleUpdate during an in-place doc swap
    //  (view.setState on tab switch). setState fires an update with
    //  docChanged=true → without the guard, onChangeRef would fire and mark
    //  the just-switched-to tab dirty. Cleared on the tick after setState +
    //  cursor/scroll restore.
    const swapRef = useRef(false);
    // ponytail: tab-switch effect runs once on mount; mount effect already
    //  built the view, so skip the first [filePath] run to avoid a redundant
    //  setState.
    const firstRunRef = useRef(true);
    // ponytail: throttle scrollTop persistence onto the active tab — scroll
    //  fires every frame; persisting per-frame would storm the store + disk.
    //  Trailing 200ms debounce coalesces a scroll burst into one write.
    //  Captures the activeTabId at SCHEDULE time (not flush time) so a tab
    //  switch between schedule and flush writes to the tab the user was
    //  scrolling, not the new active one (the race that lost scroll position
    //  on tab return).
    const setEditorScrollTopForTab = useEditorViewStateStore((s) => s.setEditorScrollTopForTab);
    const persistScrollTopRef = useRef<((top: number, tabId: string) => void) | null>(null);
    if (persistScrollTopRef.current === null) {
      persistScrollTopRef.current = debounce((top: number, tabId: string) => setEditorScrollTopForTab(tabId, top), 200);
    }
    // ponytail: word count debouncer (see handleUpdate) — created once, reads
    //  setWordCount via a ref so the closure never goes stale across renders.
    const setWordCountRef = useRef(setWordCount);
    setWordCountRef.current = setWordCount;
    const scheduleWordCountRef = useRef<(() => void) & { cancel: () => void } | null>(null);
    if (scheduleWordCountRef.current === null) {
      scheduleWordCountRef.current = debounce(() => {
        const v = viewRef.current;
        if (!v) return;
        setWordCountRef.current(countWords(v.state.doc.toString()));
      }, WORD_COUNT_DEBOUNCE_MS);
    }
    // ponytail: smart paste → table convert dialog. When a table is detected
    // on paste and the user hasn't suppressed the prompt, show a confirmation
    // modal before converting. The pending insert is held in a ref so the
    // async dialog resolution can replay it into the CodeMirror view.
    const tablePasteMode = useEditorPrefsStore((s) => s.tablePasteMode);
    const setTablePasteMode = useEditorPrefsStore((s) => s.setTablePasteMode);
    const [tableConvert, setTableConvert] = useState<{ visible: boolean; summary: string; insertText: string; rawText: string }>({
      visible: false,
      summary: '',
      insertText: '',
      rawText: '',
    });
    // ponytail: keep a ref of the latest paste mode so the paste handler
    // (created once during setup) reads the current preference instead of a
    // stale closure value. Mirrors the onChangeRef/onImagePasteRef pattern.
    const tablePasteModeRef = useRef(tablePasteMode);
    tablePasteModeRef.current = tablePasteMode;
    // ponytail: insert text at the current cursor — used by the dialog
    // resolve path to replay a held table paste once the user confirms.
    const insertTextAtCursor = (text: string) => {
      const view = viewRef.current;
      if (!view) return;
      const pos = view.state.selection.main.head;
      const insert = view.state.toText(text);
      view.dispatch({
        changes: { from: pos, to: pos, insert },
        selection: { anchor: pos + insert.length },
      });
    };
    // ponytail: resolve the convert dialog — convert or paste-as-text, and
    // persist the choice when "remember" is checked. preventDefault was
    // already called in the paste handler, so both paths replay text here.
    const resolveTableConvert = (choice: TableConvertChoice) => {
      insertTextAtCursor(choice.convert ? tableConvert.insertText : tableConvert.rawText);
      if (choice.remember) {
        setTablePasteMode(choice.convert ? 'convert' : 'text');
      }
      setTableConvert({ visible: false, summary: '', insertText: '', rawText: '' });
    };

    useImperativeHandle(ref, () => ({
      getView: () => viewRef.current,
      getScrollDOM: () => viewRef.current?.scrollDOM ?? null,
      commitPendingEdit: () => pendingEditRef.current?.commit() ?? true,
      revealLiveSource: (from: number, to: number) => {
        const view = viewRef.current;
        if (!view || !hasMarkdownLiveSource(view.state)) return false;
        const range = revealRangeForSource(view.state, from, to);
        if (!range) return false;
        view.dispatch({ effects: setMarkdownLiveSource.of(range) });
        return true;
      },
      replaceContent: (content: string) => {
        const view = viewRef.current;
        if (!view) return;
        if (markdownPath(filePath)) lineBreakRef.current = sourceLineBreak(content);
        const currentContent = view.state.doc.toString();
        const nextContent = view.state.toText(content).toString();
        if (currentContent === nextContent) return;
        // ponytail: surgical diff instead of full-doc replace. A full-doc
        // replace (from:0, to:len) invalidates CodeMirror's viewport
        // measurements and resets scroll to top on drag-resize writeback
        // (which goes through setContentExternal → externalContentVersion
        // bump → this method). Computing the common prefix/suffix and
        // dispatching only the changed middle range preserves scroll,
        // cursor, and viewport state for free.
        const oldLen = currentContent.length;
        const newLen = nextContent.length;
        let prefix = 0;
        const maxPrefix = Math.min(oldLen, newLen);
        while (prefix < maxPrefix && currentContent[prefix] === nextContent[prefix]) prefix++;
        let suffix = 0;
        const maxSuffix = Math.min(oldLen - prefix, newLen - prefix);
        while (suffix < maxSuffix && currentContent[oldLen - 1 - suffix] === nextContent[newLen - 1 - suffix]) suffix++;
        view.dispatch({
          changes: { from: prefix, to: oldLen - suffix, insert: nextContent.slice(prefix, newLen - suffix) },
        });
      },
    }));

    // ponytail: coalesced post-layout cursor-metric measurement — THE
    // cursor-sync timing fix. CodeMirror applies scrollIntoView effects
    // (outline jumps, preview-heading clicks, search results, AND the
    // auto-scroll that keeps the cursor in view while typing at the
    // viewport bottom) inside its measure() rAF, which requestMeasure()
    // schedules BEFORE the update listeners run. Measuring synchronously
    // in the listener therefore read the PRE-scroll screen Y: the preview
    // aligned to where the cursor was a frame ago and stayed off by the
    // scroll delta until the next cursor move (the persistent typing-at-
    // the-bottom / jump misalignment). Scheduling our own rAF from the
    // listener registers it AFTER CM's (rAFs run in request order), so it
    // executes after measure() → after the scroll → on the final layout.
    // Coalesced: reads the CURRENT selection at run time, so a burst of
    // updates between frames costs one measurement on the latest state.
    const measureScheduledRef = useRef(false);
    const scheduleCursorMeasure = useCallback(() => {
      if (!activeRef.current || measureScheduledRef.current) return;
      measureScheduledRef.current = true;
      requestAnimationFrame(() => {
        measureScheduledRef.current = false;
        const v = viewRef.current;
        if (!v || !activeRef.current) return;
        try {
          const sel = v.state.selection.main;
          const pos = sel.head;
          const line = v.state.doc.lineAt(pos);
          setCursorPosition(line.number, pos - line.from + 1);
          // Skip cursor-sync metrics entirely while the user has an active
          // selection (drag select, multi-line select) — the sync is for
          // single-cursor navigation only; selection moves cause rapid
          // preview jitter. Cursor position (status bar) still updates so
          // the user sees where they are.
          setHasSelection(sel.from !== sel.to);
          if (sel.from !== sel.to) return;
          const sd = v.scrollDOM;
          if (!sd) return;
          const coords = v.coordsAtPos(pos);
          if (!coords) return;
          const r = sd.getBoundingClientRect();
          // ponytail: lineFrac = the cursor's vertical position within its
          // SOURCE line's soft-wrapped block (0 at the first visual line,
          // 1 at the last). A long single-line paragraph soft-wraps in the
          // editor into N visual lines; as the cursor moves down the wraps,
          // its screen Y drops, but the preview renders one block —
          // top-aligning it (blockLineSpan=1) left the preview stuck at the
          // block top while the cursor drifted down, one visual line per
          // wrap (the reported soft-wrap drift). lineFrac maps the cursor's
          // wrap position onto the preview block height so the preview
          // tracks it. Unwrapped lines: the cursor stays on the only visual
          // line → lineFrac≈0 → top-align (no horizontal drift either,
          // since left/right movement on a single visual line never
          // changes coords.top).
          let lineFrac = 0;
          const startCoords = v.coordsAtPos(line.from);
          const endCoords = v.coordsAtPos(line.to);
          if (startCoords && endCoords) {
            const span = endCoords.bottom - startCoords.top;
            if (span > 0) {
              lineFrac = Math.min(1, Math.max(0, (coords.top - startCoords.top) / span));
            }
          }
          // ponytail: the cursor's measured Y offset below the top of the
          // FIRST line of its containing markdown BLOCK (the same block the
          // preview's cursor-sync targets). Measured, so it includes the
          // soft-wrap rows of every earlier line (line arithmetic missed
          // those and drifted the preview down one line per wrap). Anchored
          // via the syntax tree's block node, NOT a blank-line run scan: a
          // paragraph directly after a code fence / list / blockquote (no
          // blank line) shares a run with the taller block above, and the
          // run scan misattributed that whole block's editor height to the
          // paragraph's offset — the preview pinned the paragraph far ABOVE
          // the cursor (the reported 从代码块移到段落预览偏上). Resolve
          // TWICE: a pos at a block EDGE falls between nodes — side -1
          // anchors the block ENDING there (cursor at a line END, e.g. the
          // paragraph's last line — the common typing position; +1 alone
          // resolved Document there → offset 0 → the block dropped to the
          // cursor: the reported 非首行整体往下偏移，行尾对不齐、行中又对
          // 齐), and falls back to +1 when -1 lands on Document (pos at a
          // block's FIRST char, e.g. after Home). Mid-line pos resolves
          // inside the block with either side.
          let blockOffsetY = 0;
          // The 1-indexed line the offset above is anchored at (defaults to
          // the cursor's own line → offset 0/unknown). The preview
          // re-anchors the offset into each target block's frame with it —
          // inside container directives (::::tabs / ::::carousel) the
          // editor's paragraph anchor and the preview block's first line
          // differ by the directive scaffolding lines between them.
          let blockAnchorLine = line.number;
          // ponytail: the block's wrap-exact HEIGHT (first line top → last
          // line bottom) + its last source line — the multi-line
          // align-point's denominator. The preview maps the cursor's
          // RELATIVE depth (offset / height) onto the preview block because
          // the panes re-wrap differently (editor narrower, preview 800px):
          // an absolute editor-px offset applied to preview px drifted the
          // mapped text earlier in the paragraph as it grew. lineBlockAt
          // works for lines outside the rendered viewport (coordsAtPos
          // returns null there), so tall blocks partially scrolled
          // off-screen still measure; documentTop maps doc-space → screen
          // including .cm-content's padding (r.top + block.top misses it by
          // paddingTop — an ~16px constant drift measured in the user's log).
          let blockHeight = 0;
          let blockEndLine = 0;
          // any: SyntaxNode isn't exported by this @codemirror/language version;
          // the loop's null guard keeps the walk safe.
          let blockNode: any = syntaxTree(v.state).resolveInner(pos, -1);
          if (blockNode && blockNode.name === 'Document') {
            blockNode = syntaxTree(v.state).resolveInner(pos, 1);
          }
          while (blockNode && blockNode.name !== 'Document' && !MD_BLOCK_NODES.has(blockNode.name)) {
            blockNode = blockNode.parent;
          }
          if (blockNode && blockNode.name !== 'Document') {
            const blockLine = v.state.doc.lineAt(blockNode.from);
            if (blockLine.number < line.number) {
              const startBlock = v.lineBlockAt(blockLine.from);
              const topY = v.documentTop + startBlock.top - sd.scrollTop;
              blockOffsetY = Math.max(0, coords.top - topY);
              blockAnchorLine = blockLine.number;
              // ponytail: to−1 = the block's LAST char — some node ranges
              // (ListItem) end at the NEXT line's start; lineAt(to) would
              // return that line and over-count the height by one row.
              const endLine = v.state.doc.lineAt(Math.max(blockNode.from, blockNode.to - 1));
              const endBlock = v.lineBlockAt(endLine.to);
              blockHeight = Math.max(0, v.documentTop + endBlock.top + endBlock.height - sd.scrollTop - topY);
              blockEndLine = endLine.number;
            }
          }
          setCursorViewportY(coords.top - r.top, r.top, pos - line.from, coords.bottom - coords.top, lineFrac, blockOffsetY, blockAnchorLine, blockHeight, blockEndLine);
          // ponytail: the editor's line-1 phase in content space (the
          // .cm-content padding-top — scrollTop cancels out of documentTop −
          // scrollDOM-top, so this is scroll-independent). The preview's gap
          // grid pins block 0 onto it: without the phase, leading blank lines
          // / frontmatter left the first block lines ABOVE the cursor
          // (desiredRaw clamped at 0).
          setEditorContentPadTop(v.documentTop - r.top);
          // ponytail: wrap-exact screen Y of the line the preview's
          // cursor-sync requested (the ::::tabs/::::carousel line it pins).
          // lineBlockAt is wrap-exact (line arithmetic missed soft-wrap
          // rows — the pin drifted a row per wrap, the reported 严重偏下).
          // Reads the request via getState (this runs outside render);
          // measured every cursor/viewport update so the response stays
          // fresh for the effect.
          const syncLine = useEditorViewStateStore.getState().syncTargetLine;
          if (syncLine > 0 && syncLine <= v.state.doc.lines) {
            const block = v.lineBlockAt(v.state.doc.line(syncLine).from);
            const screenY = v.documentTop + block.top - sd.scrollTop;
            setSyncTargetMeasure(syncLine, screenY);
          }
        } catch {
          // Ignore errors during rapid edits (e.g. coordsAtPos with invalid position)
        }
      });
    }, [setCursorPosition, setCursorViewportY, setHasSelection, setSyncTargetMeasure, setEditorContentPadTop]);

    const handleUpdate = useCallback(
      (update: ViewUpdate) => {
        try {
          // ponytail: an in-place doc swap (view.setState on tab switch)
          //  fires this listener with docChanged/selectionSet/viewportChanged
          //  all true. Skip it entirely: onChange would mark the new tab
          //  dirty (its content just landed), cursor/scroll writeback would
          //  clobber the values we're about to restore. swapRef is cleared on
          //  the tick after setState + restore.
          if (swapRef.current) return;
          if (activeRef.current && update.viewportChanged) {
            // ponytail: persist the editor scroll top so switching files +
            //  restart restore the exact viewport (cursorLine alone only
            //  scrollIntoView's to the cursor). Throttled by persistScrollTopRef.
            //  Capture activeTabId HERE (schedule time) — the trailing debounce
            //  flushes up to 200ms later; by then a tab switch may have changed
            //  activeTabId, so writing to the flushed-time active tab would
            //  divert this scroll onto the wrong tab and leave the scrolled
            //  tab's editorScrollTop stale (wrong viewport on return).
            const sd = update.view.scrollDOM;
            const tabId = useEditorStore.getState().activeTabId;
            if (persistTabScrollRef.current && sd && tabId) persistScrollTopRef.current?.(sd.scrollTop, tabId);
            // ponytail: intentionally NO cursor re-measure here — pure editor
            // scrolls (wheel) must NOT drag the preview: true synchronized
            // scrolling isn't achievable (the panes re-wrap differently), so
            // the sync tracks only the CURSOR. Metrics re-publish on the next
            // selectionSet / the mount & tab-switch schedules.
          }
          if (update.docChanged) {
            const { doc } = update.state;
            const content = doc.sliceString(0, doc.length, lineBreakRef.current);
            onChangeRef.current?.(content);
            // ponytail: word count is a status-bar stat, not per-keystroke
            //  data — the full-doc regex split costs ~57ms/5MB on every doc
            //  change. Trailing-debounced (WORD_COUNT_DEBOUNCE_MS); reads
            //  the CURRENT doc at flush time so a tab switch between schedule
            //  and flush publishes the live tab's count, never a stale one.
            scheduleWordCountRef.current?.();
          }
          if (!activeRef.current) return;
          if (update.selectionSet) {
            // ponytail: all cursor metrics are measured in the coalesced
            // post-layout rAF (see scheduleCursorMeasure) — measuring here
            // read the PRE-scroll screen Y because CM applies scrollIntoView
            // in its measure() rAF, which runs after this listener but before
            // ours (the persistent typing-at-the-bottom misalignment).
            // setCursorPosition/setHasSelection move with the metrics so the
            // store updates atomically — the cursor-sync effect otherwise
            // ran on new-line/old-Y mixes and scrolled to a wrong spot first.
            scheduleCursorMeasure();
          }
          // Notify parent about slash menu state changes. Derived purely from
          // the document + cursor (no CodeMirror transaction, no state field),
          // so IME composition is never disturbed and the menu filters live —
          // deterministically, for both plain typing and pinyin input.
          onSlashMenuChangeRef.current?.(computeSlashMenuState(update.state));
          // Notify parent about code block menu state changes
          const cbMenuState = update.state.field(codeBlockMenuField);
          onCodeBlockMenuChangeRef.current?.(cbMenuState);
        } catch {
          // Ignore errors during rapid edits (e.g. coordsAtPos with invalid position)
        }
      },
      [setCursorPosition, setCursorViewportY, setHasSelection, scheduleCursorMeasure],
    );

    // Build a fresh EditorState for the given doc + file path. Shared by
    // the mount effect (initial create) and the tab-switch effect (in-place
    // setState on filePath change). Extensions close over current refs so a
    // tab switch picks up the latest handleUpdate / shortcuts / prefs.
    const buildState = useCallback((doc: string, path: string): EditorState => {
      const isMarkdown = markdownPath(path);
      lineBreakRef.current = isMarkdown ? sourceLineBreak(doc) : '\n';
      const commonExtensions = [
        EditorView.theme({
          '&': { fontSize: `${editorFontSize}px` },
          '.cm-scroller': { fontFamily: editorFontStack(editorFont) },
        }),
        ...(showLineNumbers ? [lineNumbers()] : []),
        highlightActiveLineGutter(),
        ...(isMarkdown ? [] : [drawSelection()]),
        history(),
        foldGutter(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        ...(readOnly ? [EditorState.readOnly.of(true)] : []),
        tabSizeCompartment.current.of([
          EditorState.tabSize.of(settingsTabSize),
          indentUnit.of(' '.repeat(settingsTabSize)),
        ]),
        indentOnInput(),
        // Markdown source is plain text: no token colours, no heading type
        // scale, no link/code decoration. Presentation lives in the preview.
        ...(isMarkdown ? [] : [folynHighlighting()]),
        bracketMatching(),
        EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{', "'", '"', '$'] } }]),
        closeBrackets(),
        autocompletion({
          override: [createFilePreviewSrcCompletion(path, () => pathSourceRef.current), createMarkdownImageCompletion(path, () => pathSourceRef.current)],
          closeOnBlur: false,
          interactionDelay: 0,
        }),
        filePreviewSrcSearchBox(),
        tooltips({ parent: document.body }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        indentationMarkers(),
        findMarksField,
        ...inlineDiffExtension,
        keymap.of([
          { key: 'Mod-a', run: selectAll },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...completionKeymap,
          ...lintKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of(handleUpdate),
        langCompartment.current.of([]),
      ];
      const markdownExtensions = isMarkdown ? [
        markdownKeymapCompartment.current.of(
          keymap.of(buildMarkdownKeymap(shortcuts, onSaveRef)),
        ),
        markdown({ base: markdownLanguage, codeLanguages }),
        markdownLiveCompartment.current.of(liveExtensions),
        ...codeBlockExtension,
        ...orderedListExtension,
        ...listEnterExtension,
        ...listTabExtension,
        ...markdownTableExtension,
        ...escExitExtension,
        ...headingFoldExtension,
        ...mathExtension,
        EditorView.lineWrapping,
        EditorView.inputHandler.of((view, from, to, text) => {
          if (text !== '`' || from === to) return false;
          const sel = view.state.sliceDoc(from, to);
          view.dispatch({
            changes: { from, to, insert: `\`${sel}\`` },
            selection: { anchor: from + 1, head: from + 1 + sel.length },
          });
          return true;
        }),
        EditorView.domEventHandlers({
          paste(event) {
            const items = event.clipboardData?.items;
            if (!items) return false;
            for (const item of Array.from(items)) {
              if (item.type.startsWith('image/')) {
                event.preventDefault();
                const file = item.getAsFile();
                if (file) {
                  const previewUrl = URL.createObjectURL(file);
                  onImagePasteRef.current?.(file, previewUrl);
                }
                return true;
              }
            }
            const html = event.clipboardData?.getData('text/html');
            const imgSrc = html ? extractImgSrcFromHtml(html) : null;
            if (imgSrc) {
              event.preventDefault();
              const view = viewRef.current;
              if (view) {
                const pos = view.state.selection.main.head;
                const md = `![](${imgSrc})`;
                view.dispatch({
                  changes: { from: pos, to: pos, insert: md },
                  selection: { anchor: pos + md.length },
                });
              }
              return true;
            }
            const plain = event.clipboardData?.getData('text/plain') ?? '';
            if (plain) {
              const mdTable = detectMarkdownTable(plain);
              if (mdTable.matched && mdTable.table) {
                event.preventDefault();
                const view = viewRef.current;
                if (view) {
                  const pos = view.state.selection.main.head;
                  const md = markdownTableToMarkdown(mdTable.table);
                  view.dispatch({
                    changes: { from: pos, to: pos, insert: md },
                    selection: { anchor: pos + md.length },
                  });
                }
                return true;
              }
              const tsv = detectTsvTable(plain);
              if (tsv) {
                const insertMd = tsvTableToMarkdown(tsv);
                const summary = `${tsv.header.length} columns × ${tsv.rows.length + 1} rows`;
                const mode = tablePasteModeRef.current;
                if (mode === 'text') {
                  return false;
                }
                if (mode === 'convert') {
                  event.preventDefault();
                  const view = viewRef.current;
                  if (view) {
                    const pos = view.state.selection.main.head;
                    view.dispatch({
                      changes: { from: pos, to: pos, insert: insertMd },
                      selection: { anchor: pos + insertMd.length },
                    });
                  }
                  return true;
                }
                event.preventDefault();
                setTableConvert({ visible: true, summary, insertText: insertMd, rawText: plain });
                return true;
              }
              const csv = detectCsvTable(plain);
              if (csv) {
                const insertMd = csvTableToMarkdown(csv);
                const summary = `${csv.header.length} columns × ${csv.rows.length + 1} rows`;
                const mode = tablePasteModeRef.current;
                if (mode === 'text') {
                  return false;
                }
                if (mode === 'convert') {
                  event.preventDefault();
                  const view = viewRef.current;
                  if (view) {
                    const pos = view.state.selection.main.head;
                    view.dispatch({
                      changes: { from: pos, to: pos, insert: insertMd },
                      selection: { anchor: pos + insertMd.length },
                    });
                  }
                  return true;
                }
                event.preventDefault();
                setTableConvert({ visible: true, summary, insertText: insertMd, rawText: plain });
                return true;
              }
            }
            return false;
          },
        }),
      ] : [];
      return EditorState.create({
        doc,
        extensions: [...commonExtensions, ...markdownExtensions],
      });
    }, [
      editorFontSize, editorFont, showLineNumbers, readOnly, settingsTabSize,
      handleUpdate, liveExtensions, shortcuts, onSaveRef,
    ]);

    // Reconfigure the language compartment for a (non-markdown) file path.
    // Shared by the mount effect and the tab-switch effect.
    const loadLanguage = useCallback((view: EditorView, path: string) => {
      const isMarkdown = !path || /\.(md|markdown|mdx|markmap)$/i.test(path);
      if (isMarkdown || !path) return;
      const isJson = /\.json$/i.test(path);
      // A file type with no grammar of its own names the language to borrow
      // (e.g. dbml → SQL).
      const borrowed = getHandlerByExtension(path.split('.').pop()?.toLowerCase() ?? '')?.editorLanguage;
      if (isJson) {
        view.dispatch({
          effects: langCompartment.current.reconfigure([
            jsonLanguage(),
            lintGutter(),
            linter(jsonLintSource, { delay: 300 }),
          ]),
        });
      } else if (borrowed) {
        const borrowedDesc = languages.find((l) => l.name === borrowed);
        if (borrowedDesc) {
          borrowedDesc.load().then((langSupport) => {
            view.dispatch({ effects: langCompartment.current.reconfigure(langSupport) });
          });
        }
      } else {
        const langDesc = LanguageDescription.matchFilename(codeLanguages, path.toLowerCase());
        if (langDesc) {
          langDesc.load().then((langSupport) => {
            view.dispatch({ effects: langCompartment.current.reconfigure(langSupport) });
          });
        }
      }
    }, []);

    // Restore cursor + scroll onto a freshly-set view state. Shared by the
    // mount effect and the tab-switch effect.
    const restoreCursorScroll = useCallback((view: EditorView) => {
      const hasSavedScroll = typeof initialScrollTop === 'number' && initialScrollTop >= 0;
      if (initialCursorLine && initialCursorLine > 0) {
        const lineCount = view.state.doc.lines;
        const targetLine = Math.min(initialCursorLine, lineCount);
        const lineInfo = view.state.doc.line(targetLine);
        const col = Math.min((initialCursorCol ?? 1) - 1, lineInfo.length);
        const cursorPos = lineInfo.from + col;
        view.dispatch({
          selection: { anchor: cursorPos },
          ...(hasSavedScroll ? {} : { scrollIntoView: true }),
        });
      }
      if (hasSavedScroll) {
        const target = initialScrollTop as number;
        const sd = view.scrollDOM;
        const apply = () => { if (sd) sd.scrollTop = target; };
        requestAnimationFrame(() => {
          apply();
          requestAnimationFrame(apply);
        });
      }
    }, [initialCursorLine, initialCursorCol, initialScrollTop]);

    useEffect(() => {
      if (!editorRef.current) return;

      const view = new EditorView({
        state: buildState(initialContent, filePath),
        parent: editorRef.current,
      });

      viewRef.current = view;
      // Live-mode zoom: publish the scroller to the zoom hook (element state
      // — see the setLiveScrollEl comment above).
      setLiveScrollEl(view.scrollDOM);
      // Live zoom sits on the .cm-scroller itself with NO size
      // compensation (markdown-preview.css): standardized zoom (WebKit
      // ≥16.4) resolves a zoomed element's own percentage/auto sizes
      // against the containing block converted to local units, so the
      // visual box stays W×H WITHOUT any calc — it never changes
      // mid-gesture: CM's own scrollDOM observer and the
      // scroll-driven remeasure (no scroll events at scrollTop=0) can both
      // stay quiet while the zoom eases, leaving CM's scale detection
      // (scaleX/scaleY, which the cursor/selection layers rely on) stale
      // for the frames in between. Observing the content DOM catches the
      // zoom frames where its rendered box changes (engines report
      // ResizeObserver sizes in different spaces; the mdPreviewZoom commit
      // effect below covers the settled state). Same jsdom guard as CM's
      // own ResizeObserver usage.
      const contentRO = typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => view.requestMeasure());
      contentRO?.observe(view.contentDOM);

      let composing = false;
      let compositionFrame: number | null = null;
      let pendingEdit: { promise: Promise<boolean>; resolve: (committed: boolean) => void } | null = null;
      const finishComposition = () => {
        compositionFrame = null;
        if (composing) return;
        if (view.compositionStarted) {
          if (pendingEdit) compositionFrame = requestAnimationFrame(finishComposition);
          return;
        }
        const edit = pendingEdit;
        pendingEdit = null;
        edit?.resolve(commitMarkdownLiveTableCell(view));
      };
      const startComposition = () => { composing = true; };
      const endComposition = () => {
        composing = false;
        // Let CodeMirror and the table input process the final input first.
        if (compositionFrame === null) compositionFrame = requestAnimationFrame(finishComposition);
      };
      const cancelPendingEdit = () => {
        composing = false;
        if (compositionFrame !== null) cancelAnimationFrame(compositionFrame);
        compositionFrame = null;
        pendingEdit?.resolve(false);
        pendingEdit = null;
      };
      pendingEditRef.current = {
        commit: () => {
          if (!composing && !view.compositionStarted && compositionFrame === null) {
            return commitMarkdownLiveTableCell(view);
          }
          if (!pendingEdit) {
            let resolve!: (committed: boolean) => void;
            const promise = new Promise<boolean>((complete) => { resolve = complete; });
            pendingEdit = { promise, resolve };
          }
          // CodeMirror can use EditContext, whose events do not bubble through view.dom.
          if (!composing && compositionFrame === null) compositionFrame = requestAnimationFrame(finishComposition);
          return pendingEdit.promise;
        },
        cancel: cancelPendingEdit,
      };
      view.dom.addEventListener('compositionstart', startComposition, true);
      view.dom.addEventListener('compositionend', endComposition, true);

      restoreCursorScroll(view);
      loadLanguage(view, filePath);
      // ponytail: publish initial cursor metrics (post-layout rAF) so the
      // preview's gap grid + sync have editorLineHeight from the first
      // paint, not only after the first cursor move.
      scheduleCursorMeasure();

      // Initial word count (immediate — the count must be right on open,
      // before any debounced flush)
      setWordCount(countWords(initialContent));

      return () => {
        view.dom.removeEventListener('compositionstart', startComposition, true);
        view.dom.removeEventListener('compositionend', endComposition, true);
        cancelPendingEdit();
        pendingEditRef.current = null;
        contentRO?.disconnect();
        view.destroy();
        viewRef.current = null;
        // Live-mode zoom: drop the scroller with the view (the zoom effect
        // removes --md-zoom from it on detach).
        setLiveScrollEl(null);
        // ponytail: drop any pending debounced count — the view is gone and
        //  the flush would publish a count for a destroyed editor.
        scheduleWordCountRef.current?.cancel();
      };
    }, []);

    // ponytail: tab switch = in-place doc swap, no view destroy/create.
    //  File identity includes the tab id, since two tabs can open one path.
    //  View mode and ordinary changes to initialContent keep the current state.
    //  swapRef silences the updateListener setState fires (docChanged→
    //  onChange would mark the new tab dirty). First run skipped: the mount
    //  effect above already built the view.
    useEffect(() => {
      if (firstRunRef.current) { firstRunRef.current = false; return; }
      const view = viewRef.current;
      if (!view) return;
      pendingEditRef.current?.cancel();
      swapRef.current = true;
      view.setState(buildState(initialContent, filePath));
      restoreCursorScroll(view);
      loadLanguage(view, filePath);
      // ponytail: the swap silences the updateListener, so the restore
      // dispatch published nothing — measure the restored tab's cursor now
      // (the rAF runs after swapRef clears, on the new doc's layout).
      scheduleCursorMeasure();
      // Immediate count for the freshly swapped-in tab (the swap silences
      // the updateListener, so nothing schedules the debounced flush).
      setWordCount(countWords(initialContent));
      // Clear swap on the next tick so the setState + restore dispatches
      // (which fire updateListener synchronously) are all silenced.
      queueMicrotask(() => { swapRef.current = false; });
    }, [filePath, tabId]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
      const view = viewRef.current;
      if (!view || !active) return;
      view.requestMeasure();
      scheduleCursorMeasure();
    }, [active, scheduleCursorMeasure]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const current = markdownLiveCompartment.current.get(view.state);
      if (current !== undefined && current !== liveExtensions) {
        const reconfigure = markdownLiveCompartment.current.reconfigure(liveExtensions);
        view.dispatch({ effects: activeRef.current && view.inView ? [reconfigure, view.scrollSnapshot()] : reconfigure });
      }
    }, [liveExtensions]);

    // Live-mode zoom (PRD §12): same gesture/keyboard interaction and the
    // same persisted value as the reading view (appearanceStore.mdPreviewZoom,
    // clamp 0.5–3) — the value survives a reading ⇄ live round trip. The hook
    // writes --md-zoom on the scroller; markdown-preview.css applies `zoom`
    // to the .cm-scroller itself (it reads its own var), so source mode
    // (no .cm-markdown-live) is unaffected and keeps the editor font size.
    usePreviewZoom(!!markdownLive && active, liveScrollEl);
    // Remeasure when the shared zoom value changes while live (debounced
    // wheel commit / keyboard jump): the CSS var write alone doesn't
    // invalidate CM's heightmap (see the contentRO comment in the mount
    // effect).
    const mdPreviewZoom = useAppearanceStore((s) => s.mdPreviewZoom);
    useEffect(() => {
      if (!markdownLive) return;
      viewRef.current?.requestMeasure();
    }, [mdPreviewZoom, markdownLive]);

    // Dynamically update tabSize when settings change
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: tabSizeCompartment.current.reconfigure([
          EditorState.tabSize.of(settingsTabSize),
          indentUnit.of(' '.repeat(settingsTabSize)),
        ]),
      });
    }, [settingsTabSize]);

    // Dynamically update markdown shortcuts when settings change
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: markdownKeymapCompartment.current.reconfigure(
          keymap.of(buildMarkdownKeymap(shortcuts, onSaveRef)),
        ),
      });
    }, [shortcuts]);

    return (
      <div
        ref={editorRef}
        className="cm-wrapper"
        style={{ fontFamily: editorFontStack(editorFont), fontSize: `${editorFontSize}px` }}
      >
        <TableConvertDialog
          visible={tableConvert.visible}
          summary={tableConvert.summary}
          onResolve={resolveTableConvert}
        />
      </div>
    );
  },
);

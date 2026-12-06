import { create } from 'zustand';
import { detectFileType, useEditorStore } from './editorStore';
import { useNavStore } from './navStore';
import { useExtensionFileViewStore } from './extensionFileViewStore';
import { debounce } from '@/utils/debounce';

/**
 * Container-state snapshot of a reading position (refactor spec Phase 4.5 —
 * 记录 Tabs 当前选择 / Collapsible 展开状态). Structurally compatible with
 * headingNav's ComponentStateSnapshot; declared locally so the store layer
 * doesn't import component code.
 */
export interface PreviewComponents {
  /** `data-source-line` of each open `.docmd-collapse` wrapper. */
  openCollapsibles: number[];
  /** `data-source-line` of each `.docmd-tabs` wrapper + active panel index. */
  tabsSelections: Array<{ line: number; active: number }>;
}

/**
 * Editor view-state split out of the legacy editorStore god-store (PR1).
 *
 * Owns cursor position, word count, and outline/AI-panel visibility — the
 * per-keystroke view state that is conceptually editor-local but written from
 * multiple components (EditorView writes cursor/wordCount; GlobalSearchPanel
 * requests doc-line jumps), so it can't live in component-local `useState`.
 *
 * Runtime-only — NOT persisted.
 *
 * Consumers (EditorView, GlobalSearchPanel, Topbar, StatusBar, …) read/write
 * these fields directly here. Behavior is identical to the old editorStore
 * fields they replaced.
 */

export interface VersionHistorySelection {
  /** Composite key (`${hash}-${ts}`) of the snapshot currently selected in the
   *  side panel. Composite (not bare hash) because content-addressable storage
   *  means the same hash can legitimately appear in multiple index entries
   *  (e.g. after a restore that re-snapshots identical content) — `ts` keeps
   *  the selection unique. When non-null AND `versionHistoryVisible` is true,
   *  WorkArea renders the snapshot content view in the editor area instead of
   *  the active editor (CodeMirror / custom). */
  selectedKey: string | null;
  /** Full snapshot content for the selected entry. `null` = not yet loaded or
   *  loading. Shown verbatim in the editor area — no diff, no on-disk read. */
  snapshotContent: string | null;
  /** Error surfaced while fetching the snapshot blob (fs read failure etc.). */
  snapshotError: string | null;
}

interface EditorViewState {
  cursorLine: number;
  cursorCol: number;
  wordCount: number;
  /** Fraction (0..1) of the cursor within the editor scroll viewport. */
  cursorViewportY: number;
  /** Top of the editor scroll viewport in screen coords (for preview alignment). */
  editorViewportTop: number;
  /** Rendered height of the editor line at the cursor (px). Used to center
   *  preview blocks on the cursor LINE center, not just its top — coordsAtPos
   *  gives the line top, so half of this offsets to the line center. */
  editorLineHeight: number;
  /** The editor's content-space Y of line 1's top (px) — the .cm-content
   *  padding-top, measured as documentTop − scrollDOM top so any padding
   *  stack is included. The preview's gap-compensation grid pins block 0
   *  onto THIS phase (blockTop = padTop + (line−1)·lineHeight), so a doc
   *  with leading blank lines / frontmatter aligns at the very top instead
   *  of clamping desiredRaw at 0 and sitting lines below the cursor.
   *  0 = not yet measured. */
  editorContentPadTop: number;
  /** Vertical fraction (0..1) of the cursor within its soft-wrapped source
   *  line (0 = first visual line, 1 = last). Lets the preview track the
   *  cursor down a wrapped single-line paragraph. ≈0 when the line isn't
   *  wrapped (cursor stays on the only visual line). */
  cursorLineFrac: number;
  /** Cursor's measured Y (px) below the top of the first line of its
   *  containing markdown BLOCK (syntax-tree anchored — the same block the
   *  preview's cursor-sync targets; NOT a blank-line run, which
   *  mis-anchors paragraphs directly after code fences/lists/blockquotes).
   *  Includes the soft-wrap rows of every earlier line — the exact
   *  editor-side anchor for pinning the preview's block tops. 0 = on the
   *  block's first line, blank cursor line, or unknown. */
  cursorBlockOffsetY: number;
  /** The 1-indexed source line cursorBlockOffsetY is anchored at (the
   *  syntax-tree block's first line; 0 = unknown → the cursor's own line).
   *  The preview re-anchors the measured offset into each target block's
   *  frame with it — inside container directives (::::tabs / ::::carousel)
   *  the editor's paragraph anchor and the preview block's first line
   *  differ by the directive scaffolding lines between them. */
  cursorBlockLine: number;
  /** The wrap-exact HEIGHT of the cursor's containing markdown BLOCK in
   *  editor px (first line top → last line bottom, measured via lineBlockAt
   *  so blocks partially scrolled off-screen still measure). Published
   *  with cursorBlockOffsetY — the preview maps the cursor's RELATIVE depth
   *  (offset / height) onto the preview block, because the two panes
   *  re-wrap the same paragraph at different widths and an absolute
   *  editor-px offset mis-maps onto preview px. 0 = unknown. */
  cursorBlockHeight: number;
  /** The 1-indexed LAST source line of the editor's syntax-tree block
   *  (0 = unknown). The editor parser is directive-blind, so inside
   *  containers its "paragraph" run extends past the preview block's span
   *  (fences + hidden siblings); the preview subtracts that below-span at
   *  one editor line height per line so the fraction's denominator matches
   *  the preview block's own line span. */
  cursorBlockEndLine: number;
  /** The source line the preview's cursor-sync wants measured (the ::::tabs
   *  / ::::carousel line while pinning the container — the preview effect
   *  writes it). 0 = none. */
  syncTargetLine: number;
  /** The wrap-exact screen Y of syncTargetLine, measured by the editor via
   *  lineBlockAt (includes soft-wrap rows — line arithmetic does not). NaN/0
   *  = not (yet) measured for that line. */
  syncTargetScreenY: number;
  /** Which line syncTargetScreenY was measured for (stale-guard: the preview
   *  only trusts the Y when this matches its requested line). */
  syncTargetMeasuredLine: number;
  /** True when the editor has an active (non-empty) text selection.
   *  Previews skip cursor-sync while the user is selecting. */
  hasSelection: boolean;
  outlineVisible: boolean;
  /** Bound window-session display name (「研究 3」; null on the main window
   *  / pre-bind). Set once by App after bindSession() — the Topbar renders
   *  it as the research-window badge so 主窗/研究窗 are visually distinct. */
  sessionLabel: string | null;
  setSessionLabel: (v: string | null) => void;
  /** Set the outline visibility directly (the auto-collapse-on-narrow-space
   *  path — unlike toggleOutline, it must not fight the drag state). */
  setOutlineVisible: (v: boolean) => void;
  /** One pending reader-navigation restore, produced by docLinkHistory
   *  (back/forward/link-with-anchor). The preview pane consumes it the next
   *  time it shows a tab whose path matches — restoring the exact scrollTop
   *  and/or scrolling to the `#fragment` heading. Single slot: reader
   *  navigation is strictly serial. `components` carries the container state
   *  snapshotted at the leaving position, replayed before the scroll so Back
   *  lands in the exact reading scene (refactor spec Phase 4.5). */
  pendingNavRestore: {
    path: string;
    scrollTop?: number;
    anchorId?: string;
    components?: PreviewComponents;
  } | null;
  /** Request a reading-position restore for `path`. Supersedes any pending
   *  request (the latest navigation wins). */
  requestPreviewNav: (path: string, restore: {
    scrollTop?: number;
    anchorId?: string;
    components?: PreviewComponents;
  }) => void;
  /** Clear the pending request (called by the preview pane on consumption). */
  consumePreviewNav: () => void;
  /** One pending doc-line jump, produced by GlobalSearchPanel's result click
   *  (open the file → land on the matched line instead of the top). WorkArea
   *  consumes it while a tab whose path matches is on screen, routing the
   *  jump exactly like a find-bar jump: markdown preview → the doc-line
   *  bridge scroller, otherwise the editor with a selection spanning the
   *  matched text. Single slot: the latest click wins (a request supersedes
   *  any pending one); WorkArea clears it on success or after its retry cap
   *  so a stale line never re-fires on a later open. */
  pendingDocLineJump: {
    path: string;
    line: number;
    colStart?: number;
    colEnd?: number;
  } | null;
  /** Request a jump to `path`:`line` for the file once it is on screen
   *  (`colStart`/`colEnd` optional — editor-route jumps select the matched
   *  text with them). Supersedes any pending request (the latest click
   *  wins). */
  requestDocLineJump: (path: string, line: number, colStart?: number, colEnd?: number) => void;
  /** Clear the pending jump (called by WorkArea on consumption or give-up). */
  consumeDocLineJump: () => void;
  aiPanelVisible: boolean;
  /** Right-dock terminal panel visibility (independent of the AI panel). */
  terminalPanelVisible: boolean;
  /** Right-dock terminal panel visibility (mutually exclusive with bottom dock). */
  terminalInRightDock: boolean;
  terminalRightWidth: number;
  /** Version-history side-panel visibility (PR3). Toggled from the Topbar
   *  History button; the panel itself lives in WorkArea. */
  versionHistoryVisible: boolean;
  /** Selected snapshot + diff state for the version-history panel. Lifted to
   *  the store (PR4) so WorkArea can render the diff view in the editor area
   *  without prop-drilling through the panel. */
  versionHistorySelection: VersionHistorySelection;

  /** Focus mode: hides the top bar, activity bar, left sidebar, right AI
   *  dock, terminal, and status bar so only the editor/preview area remains.
   *  Toggled via Cmd/Ctrl+Shift+F or the Topbar button. Runtime-only. */
  focusMode: boolean;

  setCursorPosition: (line: number, col: number) => void;
  /** Persist the editor scroll top onto the active tab (survives tab
   *  switches + disk persistence). Throttled at the call site. */
  setEditorScrollTop: (top: number) => void;
  /** Persist the editor scroll top onto a specific tab. Used by the
   *  debounced scroll-persistence path: the debounce captures the
   *  activeTabId at schedule time so a flush after a tab switch writes
   *  to the tab the user was actually scrolling, not the new active one
   *  (the trailing-edge race that lost scroll position on tab return). */
  setEditorScrollTopForTab: (tabId: string, top: number) => void;
  /** Persist the preview scroll top onto a specific tab (survives tab
   *  switches + disk persistence). Throttled at the call site. */
  setPreviewScrollTopForTab: (tabId: string, top: number) => void;
  /** Persist the preview's container-state snapshot (open collapsibles /
   *  tabs selections — refactor spec Phase 4.5) onto a specific tab, so
   *  back/forward can replay the exact reading scene. Debounced at the
   *  call site. */
  setPreviewComponentsForTab: (tabId: string, snap: PreviewComponents) => void;
  setWordCount: (count: number) => void;
  setCursorViewportY: (y: number, viewportTop: number, cursorCol: number, lineHeight: number, lineFrac: number, blockOffsetY: number, blockAnchorLine: number, blockHeight?: number, blockEndLine?: number) => void;
  setEditorContentPadTop: (px: number) => void;
  setSyncTargetLine: (line: number) => void;
  setSyncTargetMeasure: (line: number, screenY: number) => void;
  setHasSelection: (v: boolean) => void;
  toggleOutline: () => void;
  toggleAiPanel: () => void;
  /** Show the terminal panel in the bottom dock (used by the Topbar terminal icon). */
  openTerminalDock: () => void;
  /** Show the terminal panel in the right dock. */
  showTerminalInRightDock: () => void;
  /** Set the right-dock terminal column width. */
  setTerminalRightWidth: (width: number) => void;
  /** Hide the terminal panel. */
  closeTerminalPanel: () => void;
  /** Toggle the version-history side panel. */
  toggleVersionHistory: () => void;
  /** Set version-history panel visibility (used to force-close on tab switch). */
  setVersionHistoryVisible: (v: boolean) => void;
  /** Set the version-history selection (selected key + snapshot content +
   *  error). Pass `null` key to clear (panel close, restore success, tab
   *  switch). */
  setVersionHistorySelection: (sel: VersionHistorySelection) => void;
  /** Toggle focus mode on/off. */
  toggleFocusMode: () => void;
  /** Set focus mode explicitly (used to force-exit when leaving the editor page). */
  setFocusMode: (v: boolean) => void;

  /** Presentation mode (Yuque-style 演示模式): fullscreen slide overlay of
   *  the active markdown doc, split at its highest heading level. Runtime-only. */
  presentationMode: boolean;
  /** Toggle presentation mode on/off (no-op guard: only markdown tabs present a deck). */
  togglePresentationMode: () => void;
  /** Set presentation mode explicitly (used by the overlay's Esc/× exit). */
  setPresentationMode: (v: boolean) => void;

  /** Markmap reading view (思维导图): the markdown reading pane swaps its
   *  rendered body for a mind map of the same document. Lifted out of
   *  PreviewPane's local state (PRD §12) so the LIVE view's rail button
   *  can enter it (switch to reading + turn it on) and WorkArea can reset
   * it when the view leaves reading mode — otherwise live mode would show
   * a highlighted rail button for a state it cannot display. Runtime-only,
   * strictly reading-view: false whenever the shown mode is not `preview`.
   *  The derived asset base etc. stay local to PreviewPane. */
  markmapMode: boolean;
  /** Set markmap mode directly (no-op when equal, mirrors setOutlineVisible). */
  setMarkmapMode: (v: boolean) => void;
}

// ponytail: P2 — the per-tab cursor persistence is debounced (trailing,
// 400ms). setCursorPosition fires on EVERY cursor move (per rAF while
// typing / arrow keys); mapping the whole tabs array per move re-rendered
// every editorStore `tabs` subscriber (the TabBar) on each keystroke. The
// runtime cursorLine/Col (status bar, cursor-sync) stay synchronous — only
// the restore-on-reopen write is delayed; the tabId is captured at schedule
// time so a flush after a tab switch still writes the tab the cursor was
// in (same pattern as the debounced editorScrollTop persistence).
const persistTabCursor = debounce((tabId: string, line: number, col: number) => {
  useEditorStore.setState((state) => ({
    tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, cursorLine: line, cursorCol: col } : t)),
  }));
}, 400);

export const useEditorViewStateStore = create<EditorViewState>((set, get) => ({
  cursorLine: 1,
  cursorCol: 1,
  wordCount: 0,
  cursorViewportY: 0,
  editorViewportTop: 0,
  editorLineHeight: 0,
  cursorLineFrac: 0,
  editorContentPadTop: 0,
  cursorBlockOffsetY: 0,
  cursorBlockLine: 0,
  cursorBlockHeight: 0,
  cursorBlockEndLine: 0,
  syncTargetLine: 0,
  syncTargetScreenY: 0,
  syncTargetMeasuredLine: 0,
  hasSelection: false,
  outlineVisible: false,
  sessionLabel: null,
  pendingNavRestore: null,
  pendingDocLineJump: null,
  aiPanelVisible: false,
  terminalPanelVisible: false,
  terminalInRightDock: false,
  terminalRightWidth: 300,
  versionHistoryVisible: false,
  versionHistorySelection: { selectedKey: null, snapshotContent: null, snapshotError: null },
  focusMode: false,
  presentationMode: false,
  markmapMode: false,

  setCursorPosition: (line, col) => {
    // ponytail: cursor is also persisted onto the active tab so it survives tab
    // switches. The tab still lives in editorStore (PR2 keeps tabs there), so we
    // delegate the tab write — debounced (see persistTabCursor above). The
    // store's own fields stay synchronous for the status bar + cursor-sync.
    const activeTabId = useEditorStore.getState().activeTabId;
    set({ cursorLine: line, cursorCol: col });
    if (activeTabId) persistTabCursor(activeTabId, line, col);
  },

  setEditorScrollTop: (top) => {
    // ponytail: mirror setCursorPosition — persist scrollTop onto the active
    // tab so the exact viewport (not just cursorLine's scrollIntoView center)
    // survives tab switches + restart. Throttled by the FolynEditor caller.
    const activeTabId = useEditorStore.getState().activeTabId;
    if (activeTabId) {
      useEditorStore.setState((state) => ({
        tabs: state.tabs.map((t) =>
          t.id === activeTabId ? { ...t, editorScrollTop: top } : t,
        ),
      }));
    }
  },

  setEditorScrollTopForTab: (tabId, top) => {
    // ponytail: write scrollTop to a SPECIFIC tab, not the current
    // activeTabId. The debounced scroll-persistence caller captures
    // activeTabId at schedule time and passes it here on flush, so a tab
    // switch between schedule and flush no longer diverts the old tab's
    // scrollTop onto the new tab (the trailing-edge debounce race that left
    // the old tab's editorScrollTop stale → wrong viewport on return).
    useEditorStore.setState((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === tabId ? { ...t, editorScrollTop: top } : t,
      ),
    }));
  },

  setPreviewScrollTopForTab: (tabId, top) => {
    // ponytail: persist the preview pane scrollTop onto the tab that was
    // scrolled so switching files resumes each file's exact preview position.
    // Named tab, not activeTabId — same trailing-debounce race as
    // setEditorScrollTopForTab. Throttled by the PreviewPane caller.
    useEditorStore.setState((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === tabId ? { ...t, previewScrollTop: top } : t,
      ),
    }));
  },

  setPreviewComponentsForTab: (tabId, snap) => {
    // Phase 4.5: persist the preview's container-state snapshot (open
    // collapsibles, tabs selections) onto the shown tab so back/forward and
    // tab returns replay the exact reading scene. Named tab, not activeTabId
    // — same rationale as setPreviewScrollTopForTab. Skips shallow-equal
    // writes (the debounced observer fires often).
    useEditorStore.setState((state) => {
      const t = state.tabs.find((x) => x.id === tabId);
      if (!t) return state;
      const prev = t.previewComponents;
      const same = prev
        && prev.openCollapsibles.length === snap.openCollapsibles.length
        && prev.openCollapsibles.every((v, i) => v === snap.openCollapsibles[i])
        && prev.tabsSelections.length === snap.tabsSelections.length
        && prev.tabsSelections.every((v, i) => v.line === snap.tabsSelections[i].line && v.active === snap.tabsSelections[i].active);
      if (same) return state;
      return {
        tabs: state.tabs.map((x) =>
          x.id === tabId ? { ...x, previewComponents: snap } : x,
        ),
      };
    });
  },

  setWordCount: (count) => set({ wordCount: count }),
  setCursorViewportY: (y, viewportTop, cursorCol, lineHeight, lineFrac, blockOffsetY, blockAnchorLine, blockHeight = 0, blockEndLine = 0) => set({ cursorViewportY: y, editorViewportTop: viewportTop, cursorCol, editorLineHeight: lineHeight, cursorLineFrac: lineFrac, cursorBlockOffsetY: blockOffsetY, cursorBlockLine: blockAnchorLine, cursorBlockHeight: blockHeight, cursorBlockEndLine: blockEndLine }),
  setSyncTargetLine: (line) => set({ syncTargetLine: line }),
  setEditorContentPadTop: (px) => {
    // ponytail: no-op guard — republished every cursor measure; a store write
    // re-renders the preview + re-runs the gap-compensation effect.
    if (get().editorContentPadTop === px) return;
    set({ editorContentPadTop: px });
  },
  setSyncTargetMeasure: (line, screenY) => {
    // ponytail: skip no-op writes — the editor re-measures on every cursor
    // update (the post-layout rAF publisher), and each store write re-renders
    // the preview + re-runs the cursor-sync effect.
    if (get().syncTargetMeasuredLine === line && get().syncTargetScreenY === screenY) return;
    set({ syncTargetMeasuredLine: line, syncTargetScreenY: screenY });
  },
  setHasSelection: (v) => set({ hasSelection: v }),

  toggleOutline: () => set((state) => ({ outlineVisible: !state.outlineVisible })),
  setOutlineVisible: (v) => set((state) => (state.outlineVisible === v ? state : { outlineVisible: v })),
  setSessionLabel: (v) => set((state) => (state.sessionLabel === v ? state : { sessionLabel: v })),
  requestPreviewNav: (path, restore) => set({ pendingNavRestore: { path, ...restore } }),
  consumePreviewNav: () => set((state) => (state.pendingNavRestore ? { pendingNavRestore: null } : state)),
  requestDocLineJump: (path, line, colStart, colEnd) => set({ pendingDocLineJump: { path, line, colStart, colEnd } }),
  consumeDocLineJump: () => set((state) => (state.pendingDocLineJump ? { pendingDocLineJump: null } : state)),
  toggleAiPanel: () => set((state) => ({ aiPanelVisible: !state.aiPanelVisible })),

  openTerminalDock: () => set({ terminalPanelVisible: true, terminalInRightDock: false }),

  showTerminalInRightDock: () => set({ terminalPanelVisible: false, terminalInRightDock: true }),

  setTerminalRightWidth: (width) => set({ terminalRightWidth: width }),

  closeTerminalPanel: () => set({ terminalPanelVisible: false, terminalInRightDock: false }),

  toggleVersionHistory: () => set((state) => ({ versionHistoryVisible: !state.versionHistoryVisible, versionHistorySelection: { selectedKey: null, snapshotContent: null, snapshotError: null } })),
  setVersionHistoryVisible: (v) => set({ versionHistoryVisible: v, versionHistorySelection: { selectedKey: null, snapshotContent: null, snapshotError: null } }),
  setVersionHistorySelection: (sel) => set({ versionHistorySelection: sel }),

  toggleFocusMode: () => set((state) => ({ focusMode: !state.focusMode })),
  setFocusMode: (v) => set({ focusMode: v }),

  // ponytail: toggle only enters when a markdown tab is active — the command
  // palette / shortcut entry points call this blindly; the guard keeps a
  // non-markdown tab from opening an empty overlay.
  togglePresentationMode: () => {
    // On an extension page the shortcut presents the file that page shows.
    if (useNavStore.getState().currentPage.startsWith('ext:')) {
      const view = useExtensionFileViewStore.getState();
      if (view.presenting) return view.setPresenting(null);
      if (view.current && detectFileType(view.current.path) === 'markdown') view.setPresenting(view.current);
      return;
    }
    const activeTab = useEditorStore.getState().tabs.find((t) => t.id === useEditorStore.getState().activeTabId);
    if (!get().presentationMode && activeTab?.fileType !== 'markdown') return;
    set((state) => ({ presentationMode: !state.presentationMode }));
  },
  setPresentationMode: (v) => set({ presentationMode: v }),
  setMarkmapMode: (v) => set((state) => (state.markmapMode === v ? state : { markmapMode: v })),
}));

import { useRef, useState, useCallback, useEffect, useLayoutEffect, useMemo, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore, type ViewMode } from '@/store/editorStore';
import { useDiffReviewStore } from '@/store/diffReviewStore';
import { useEditorPrefsStore } from '@/store/editorPrefsStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { useVaultStore } from '@/store/vaultStore';
import { useSessionsUiStore } from '@/store/sessionsUiStore';
import { SessionDetailView } from '@/components/sessions/SessionDetailView';
import { EvidenceViewer } from '@/components/sessions/EvidenceViewer';
import { KnowledgeWorkbench } from '@/components/knowledge/KnowledgeWorkbench';
import type { FolynEditorHandle } from '@/editor/EditorView';
import { EditorView } from '@codemirror/view';
import { getHandlerById, getDefaultMode, getMode } from '../file-types/registry';
import { resolveSupportedModes } from '../file-types/modeAvailability';
import type { PreviewProps } from '../file-types/types';
import { setActiveEditorHandle } from '@/services/editorHandleRegistry';
import { hideAllWebviews } from '../file-types/web/WebViewer';
import { TabBar } from './TabBar';
import { EditorPane } from './EditorPane';
import { PreviewPane } from './PreviewPane';
import { PreviewActionsContext } from './PreviewActionsContext';
import { OutlineSidebar } from './OutlineSidebar';
import { navigateToHeadingLine, navigateToDocLine, snapshotComponentState } from '@/components/file-types/markdown/headingNav';
import { scrollPreviewToDocLine } from '@/components/file-types/markdown/docLineNavBridge';
import { FindBar } from '@/components/file-types/markdown/FindBar';
import { useFindUiStore } from '@/store/findUiStore';
import { useSearchStore } from '@/store/searchStore';
import { useCommandPaletteStore } from '@/store/commandPaletteStore';
import { useDocLinkHistory } from '@/store/docLinkHistory';
import { VersionHistoryPanel, isVersionableTab } from './VersionHistoryPanel';
import { VersionHistoryContentView } from './VersionHistoryContentView';
import { PresentationOverlay } from './PresentationOverlay';
import { FileLoadingView } from './FileLoadingView';
import { WorkAreaEmptyState } from './WorkAreaEmptyState';
import { isFindEligible } from './findEligibility';
import { runDocLineJumpRetry } from './docLineJump';
import { closeTab as closeTabWithSnapshot, saveFile } from '@/services/editorIoService';
import { editorReadingAnchor, previewReadingAnchor, type ReadingAnchor } from './markdownViewAnchor';
import { CommentPanel } from '@/components/comments/CommentPanel';
import { CommentFloatingUi } from '@/components/comments/CommentFloatingUi';
import { CommentReviewModal } from '@/components/comments/CommentReviewModal';
import { useCommentStore } from '@/store/commentStore';
import { CommentPanelButton } from '@/components/comments/CommentPanelButton';

// ponytail: inline `kind: 'component'` editors (Excalidraw / rich-text / web)
// currently have no per-tab abort lifecycle. A never-aborting signal keeps the
// FilePresentationContext shape complete for extensions that opt into it;
// host-owned editors simply ignore it. Upgrade: thread a real per-tab
// AbortController through EditorStore if a future editor needs cancellation.
const neverAborts: AbortSignal = new AbortController().signal;

/** The loading skeleton stays at least this long on every file open or tab switch. */
const MIN_SKELETON_MS = 100;
/** How many tabs' previews stay mounted (the shown one included). */
const KEPT_PREVIEWS = 8;
/** How long the global-search open-jump waits for its target (editor mount /
 *  preview bridge claim) before giving up and consuming the slot. Mirrors
 *  PreviewPane's NAV_ANCHOR_WAIT_MS. */
const DOC_LINE_JUMP_WAIT_MS = 3000;

type ModeRegistration = ReturnType<typeof getMode>;
type Handler = ReturnType<typeof getHandlerById>;

/** For a 'component' mode: preview-pane (cursor-sync wrapper) vs inline. */
function componentVia(m: ModeRegistration): 'preview-pane' | 'inline' | null {
  if (!m || m.kind !== 'component') return null;
  return m.via ?? (m.id === 'preview' ? 'preview-pane' : 'inline');
}

/** The mode a file shows in the PreviewPane under `mode`: the right side of a
 *  split, or a preview-pane component mode. */
function previewModeOf(handler: Handler, mode: ViewMode): ModeRegistration | null {
  const m = handler ? getMode(handler, mode) : undefined;
  if (m?.kind === 'split') return getMode(handler, m.split!.right) ?? null;
  return componentVia(m) === 'preview-pane' ? m ?? null : null;
}
/** Length of the slide-in once the skeleton goes away. */
const REVEAL_MS = 300;

export function WorkArea({ focusMode }: { focusMode?: boolean }) {
  const { t } = useTranslation();
  const viewMode = useEditorStore((state) => state.viewMode);
  const setViewMode = useEditorStore((state) => state.setViewMode);
  const activePanel = useEditorStore((state) => state.activePanel);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const allTabs = useEditorStore((state) => state.tabs);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);
  const mruOrder = useEditorStore((state) => state.mruOrder);
  const stepMru = useEditorStore((state) => state.stepMru);
  const togglePinAction = useEditorStore((state) => state.togglePin);
  const updateTabContent = useEditorStore((state) => state.updateTabContent);
  const markTabDirty = useEditorStore((state) => state.markTabDirty);
  const isFileLoading = useEditorStore((state) => state.isFileLoading);
  const externalContentVersion = useDiffReviewStore((state) => state.externalContentVersion);
  const setContentExternal = useDiffReviewStore((state) => state.setContentExternal);
  const versionHistoryVisible = useEditorViewStateStore((s) => s.versionHistoryVisible);
  const versionHistorySelectedKey = useEditorViewStateStore((s) => s.versionHistorySelection.selectedKey);
  const presentationMode = useEditorViewStateStore((s) => s.presentationMode);

  // Filter tabs by the active activity panel
  const tabs = allTabs.filter((t) => t.activity === activePanel);
  // The tab whose content is rendered. It trails activeTabId by a frame on a
  // switch so the loading skeleton paints before the new file renders (a large
  // markdown file blocks the main thread for a few hundred ms).
  const [shownTabId, setShownTabId] = useState(activeTabId);
  const activeTab = tabs.find((t) => t.id === shownTabId);
  const showLineNumbers = useEditorPrefsStore((s) => s.showLineNumbers);
  const settingsTabSize = useEditorPrefsStore((s) => s.tabSize);
  const wrapColumn = useEditorPrefsStore((s) => s.wrapColumn);
  const editorFont = useEditorPrefsStore((s) => s.editorFont);
  const editorFontSize = useEditorPrefsStore((s) => s.editorFontSize);
  const markdownLiveEnabled = useEditorPrefsStore((s) => s.enableMarkdownLiveMode);
  const markdownSplitEnabled = useEditorPrefsStore((s) => s.enableMarkdownSplitMode);
  const vaultRoot = useVaultStore((s) => s.currentVault?.basePath ?? '');

  // ── Sessions panel main-area views ─────────────────────────────────────
  // ponytail: the Sessions SIDEBAR is list-only (224px); the conversation
  // detail and the saved-evidence fallback render here in the work area
  // (VersionHistoryContentView precedent: a full-area view replacing the
  // empty state). No file tab ever gets activity === 'sessions' (detectActivity
  // always returns 'files'), so this branch only replaces the empty state.
  const sessionsDetail = useSessionsUiStore((s) => s.detail);
  const sessionsDetailLoading = useSessionsUiStore((s) => s.detailLoading);
  const sessionsEvidence = useSessionsUiStore((s) => s.evidence);
  const closeEvidence = useSessionsUiStore((s) => s.closeEvidence);
  const showSessionsEvidence = activePanel === 'sessions' && sessionsEvidence !== null;
  const showSessionsDetail = activePanel === 'sessions'
    && sessionsEvidence === null
    && (sessionsDetail !== null || sessionsDetailLoading);

  const editorRef = useRef<FolynEditorHandle>(null);
  const getEditorView = useCallback(() => editorRef.current?.getView() ?? null, []);
  const retainedEditorTabRef = useRef<string | null>(null);
  const pendingModeAnchorRef = useRef<(ReadingAnchor & { tabId: string; mode: ViewMode; generation: number }) | null>(null);
  const anchorGenerationRef = useRef(0);
  const invalidateModeAnchor = () => { anchorGenerationRef.current++; };
  // Preview body div (forwarded ref from PreviewPane) so the outline sidebar —
  // now a split-level sibling, not inside the preview — can still scroll the
  // preview to a heading on click.
  const previewBodyRef = useRef<HTMLDivElement>(null);
  const [previewActionsTarget, setPreviewActionsTarget] = useState<HTMLDivElement | null>(null);

  // ── Selection comments (Markdown + HTML previews) ─────────────────────
  const commentablePath =
    activeTab &&
    (activeTab.fileType === 'markdown' || activeTab.fileType === 'html')
      ? activeTab.path
      : null;
  const commentable = !!commentablePath;
  const commentsPanelOpen = useCommentStore((s) => s.panelOpen);
  useEffect(() => {
    if (!commentablePath) return;
    void useCommentStore.getState().ensureLoaded(commentablePath);
  }, [commentablePath]);

  useEffect(() => {
    const store = useCommentStore.getState();
    store.setDraft(null);
    store.closeCard();
    store.cancelRelink();
    store.selectThread(null);
  }, [activeTabId]);

  // Get the handler for the active tab
  const handler = activeTab ? getHandlerById(activeTab.fileType) : undefined;

  // Hide all webviews when switching to a non-web tab
  const prevTabIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (activeTabId !== prevTabIdRef.current) {
      // Hide every native webview on ANY tab switch. The active web tab's
      // WebViewer re-shows itself via its position-sync effect, so nothing
      // stale can cover the newly selected file page.
      hideAllWebviews();

      prevTabIdRef.current = activeTabId;
    }

    // Wait until the active tab is the one rendered: during a switch the store's
    // viewMode already belongs to the new tab while the old one is still shown.
    if (activeTabId && handler && shownTabId === activeTabId) {
      const supported = resolveSupportedModes(handler, {
        markdownLive: markdownLiveEnabled,
        markdownSplit: markdownSplitEnabled,
      });
      if (supported.length > 0 && !supported.includes(viewMode)) {
        // 当前 viewMode 不被该文件类型支持（如从 HTML 的 'visual' 切到 markdown），
        // 重置为该 handler 的默认模式或首个支持模式，避免所有渲染门为 false 导致编辑区空白。
        setViewMode(getDefaultMode(handler) ?? supported[0]);
      } else if (getDefaultMode(handler) && !activeTab?.viewMode && viewMode !== getDefaultMode(handler)) {
        setViewMode(getDefaultMode(handler)!);
      }
    }
  }, [activeTabId, shownTabId, handler, viewMode, setViewMode, activeTab, markdownLiveEnabled, markdownSplitEnabled]);

  // Pane resize (editor vs preview split ratio)
  const [editorFlex, setEditorFlex] = useState(1);
  const [previewFlex, setPreviewFlex] = useState(1);
  const splitDragging = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLDivElement>(null);

  // Loading skeleton on every file open and tab switch: it covers the content
  // area from the click, for at least MIN_SKELETON_MS and until the file has
  // loaded, while the new file renders underneath; then the content slides up
  // into place. Web tabs are native webviews drawn over the page and get none.
  const activeIsWeb = tabs.find((t) => t.id === activeTabId)?.fileType === 'web';
  const [skeletonSince, setSkeletonSince] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!activeTabId || activeIsWeb) {
      setShownTabId(activeTabId);
      if (!isFileLoading) setSkeletonSince(null);
      return;
    }
    // A newly opened file already shows it from the start of loading.
    setSkeletonSince((since) => since ?? performance.now());
    // Render the new tab after the skeleton has painted: the timeout queued
    // from a frame callback runs once that frame is on screen.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setShownTabId(activeTabId), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [activeTabId]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (isFileLoading) setSkeletonSince((since) => since ?? performance.now());
  }, [isFileLoading]);
  useEffect(() => {
    if (skeletonSince === null || isFileLoading || shownTabId !== activeTabId) return;
    const timer = setTimeout(
      () => setSkeletonSince(null),
      Math.max(0, skeletonSince + MIN_SKELETON_MS - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [skeletonSince, isFileLoading, shownTabId, activeTabId]);

  const showSkeleton = skeletonSince !== null;
  const skeletonWasShownRef = useRef(false);
  useLayoutEffect(() => {
    const wasShown = skeletonWasShownRef.current;
    skeletonWasShownRef.current = showSkeleton;
    const container = splitContainerRef.current;
    if (!wasShown || showSkeleton || !container || !activeTab || activeIsWeb) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = container.animate(
      [{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }],
      { duration: REVEAL_MS, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
    return () => animation.cancel();
  }, [showSkeleton]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!splitDragging.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const left = outlineRef.current?.getBoundingClientRect().right ?? rect.left;
      const width = rect.right - left;
      if (width <= 0) return;
      const ratio = (e.clientX - left) / width;
      const clamped = Math.max(0.2, Math.min(0.8, ratio));
      setEditorFlex(clamped);
      setPreviewFlex(1 - clamped);
    };
    const handleMouseUp = () => {
      if (splitDragging.current) {
        splitDragging.current = false;
        document.body.style.cursor = '';
        document.documentElement.classList.remove('is-resizing');
      }
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  // ponytail: preview-heading click → move the editor cursor to that
  // heading's source line + scroll it into view. Setting the selection
  // (not just scrolling) is what makes cursor-sync联动: the editor's
  // updateListener writes the new cursorLine/cursorViewportY into the
  // store, so PreviewPane's cursor-sync effect re-aligns the preview to
  // the same heading — both panes land on it together. When sync is off,
  // the cursor still lands on the heading (a cleaner "jump to content").
  // `focus: false` is for the find bar: jumping must NOT steal focus from
  // the find input, or keystrokes typed after a find-as-you-type jump land
  // in the editor instead of the query field.
  const scrollEditorToLine = useCallback((line: number, opts?: { focus?: boolean; colStart?: number; colEnd?: number }) => {
    const view = editorRef.current?.getView();
    if (!view) return;
    const doc = view.state.doc;
    if (line < 1 || line > doc.lines) return;
    const lineInfo = doc.line(line);
    const from = lineInfo.from;
    if (opts?.focus !== false) view.focus();
    // find-bar jumps land ON the match: the selection spans the matched
    // text (colStart/colEnd from the source match) instead of collapsing
    // at the line head, so the editor shows exactly what was found.
    const matchStart = opts?.colStart != null ? from + Math.min(opts.colStart, lineInfo.length) : null;
    const matchEnd = opts?.colStart != null ? from + Math.min(opts.colEnd ?? opts.colStart, lineInfo.length) : null;
    const selection = matchStart !== null && matchEnd !== null
      ? { anchor: matchStart, head: matchEnd }
      : { anchor: from };
    view.dispatch({
      selection,
      effects: EditorView.scrollIntoView(from, { y: 'start' }),
    });
    // A find match, outline heading or doc link may sit inside a rendered
    // live block (table, fence, container, image, formula). Only these
    // navigation paths reveal that block's source; ordinary pointer
    // selection keeps it rendered. The live editor ignores targets that are
    // already visible.
    const revealFrom = matchStart ?? from;
    const revealTo = matchEnd ?? revealFrom;
    editorRef.current?.revealLiveSource?.(revealFrom, revealTo);
  }, []);

  // Outline heading click (spec 4.4): record the current reading position
  // on the tab's navigation trail (Back returns to it), then jump the
  // preview precisely to the heading's source line — headingNav reveals
  // hidden containers (inactive tabs / closed collapsibles) and mounts far
  // windowed chunks on the way — and land the editor cursor on the same
  // line (in split mode that selection re-aligns cursor-sync to it).
  const handleOutlineHeadingClick = useCallback((line: number) => {
    const container = previewBodyRef.current;
    if (container) {
      useDocLinkHistory.getState().pushPosition(
        container.scrollTop,
        snapshotComponentState(container),
      );
      navigateToHeadingLine(container, line);
    }
    if (!container || useEditorStore.getState().viewMode === 'split') scrollEditorToLine(line);
  }, [scrollEditorToLine]);

  // ── Presentation resolution ─────────────────────────────────────────────
  // Resolve the active mode (provider.modes) for the current viewMode, then
  // derive what to render. The shell owns the split layout + resizer (doc §13.3);
  // 'shell-editor' = the host's built-in CodeMirror (EditorPane).
  const shownViewMode = activeTab && shownTabId !== activeTabId
    ? activeTab.viewMode ?? getDefaultMode(handler) ?? viewMode
    : viewMode;
  const activeMode = handler ? getMode(handler, shownViewMode) : undefined;
  const showCodeMirror = activeMode?.kind === 'shell-editor';
  const showSplit = activeMode?.kind === 'split';
  const splitParts = showSplit && activeMode?.kind === 'split'
    ? { left: getMode(handler, activeMode.split!.left), right: getMode(handler, activeMode.split!.right) }
    : null;
  const inlineMode = componentVia(activeMode) === 'inline' && activeTab?.fileType !== 'web' ? activeMode : null;
  const previewMode = previewModeOf(handler, shownViewMode);
  const showPreview = !!previewMode && !!previewMode?.component;
  // Most recently shown first. Hidden panes of these tabs stay mounted (up to
  // KEPT_PREVIEWS, the shown one included); closed tabs drop out.
  const [recentPreviewIds, setRecentPreviewIds] = useState<string[]>([]);
  useEffect(() => {
    if (!showPreview || !shownTabId) return;
    setRecentPreviewIds((ids) => (ids[0] === shownTabId ? ids : [shownTabId, ...ids.filter((id) => id !== shownTabId)].slice(0, KEPT_PREVIEWS)));
  }, [shownTabId, showPreview]);
  const keptPreviewIds = new Set(
    [...(showPreview && activeTab ? [activeTab.id] : []), ...recentPreviewIds]
      .filter((id) => tabs.some((t) => t.id === id))
      .slice(0, KEPT_PREVIEWS),
  );
  const previewTabs = tabs.filter((t) => keptPreviewIds.has(t.id));
  const showSplitResizer = showSplit;
  // Split editor side: shell-editor (left) for codemirror types.
  const showCodeMirrorInSplit = showSplit && splitParts?.left?.kind === 'shell-editor';
  const inlineEditorInSplit = showSplit && splitParts?.left && componentVia(splitParts.left) === 'inline' && activeTab?.fileType !== 'web' ? splitParts.left : null;

  // ponytail: when the version-history side panel is open AND a snapshot is
  // selected, swap the entire editor area for the diff view. Single branch
  // covers CodeMirror + custom editors + preview split — the diff view fills
  // the area the editor normally would. Editor / preview / resizer all stay
  // unmounted for the duration so their scroll state and CodeMirror view
  // don't have to coexist with the diff. Selection clears on panel close /
  // restore / tab switch (handled in the panel) — this flag follows.
  const showVersionHistoryDiff = versionHistoryVisible
    && versionHistorySelectedKey !== null
    && isVersionableTab(activeTab);

  const editorVisible = showCodeMirror || showCodeMirrorInSplit;
  const markdownLive = activeTab?.fileType === 'markdown' && shownViewMode === 'live';
  // PRD §13.2 — presenting from live mode makes the mounted editor pane
  // itself the fullscreen surface (editable), instead of the read-only
  // PresentationOverlay deck. Reading-mode presentation keeps the deck.
  const liveFullscreen = presentationMode && markdownLive;
  // The editor stays the ACTIVE controller during a live fullscreen (find
  // routing / docLineJump / activeEditorHandle keep working); only the
  // read-only deck presentation deactivates it, as before.
  const editorActive = editorVisible && shownTabId === activeTabId && !showVersionHistoryDiff && !(presentationMode && !markdownLive);
  // Markmap is strictly a reading-view state (PRD §12): only the reading pane
  // renders MarkmapCanvas. The Topbar's markmap button ENTERS it from live
  // (sets the flag, then switches the mode), so the flag must not linger on after the
  // shown mode leaves `preview` — reset it there, else live mode shows a
  // highlighted rail button for a state it cannot display. Runs when
  // shownViewMode changes (not on every markmapMode write: the enter path
  // sets the flag first, and the subsequent mode switch to preview must NOT
  // clear it). File-type-agnostic on purpose — markmap only ever renders for
  // markdown, and the check is cheap.
  useEffect(() => {
    if (shownViewMode !== 'preview' && useEditorViewStateStore.getState().markmapMode) {
      useEditorViewStateStore.getState().setMarkmapMode(false);
    }
  }, [shownViewMode]);
  const retainMarkdownEditor = activeTab?.fileType === 'markdown' && showPreview && retainedEditorTabRef.current === activeTab.id;
  useLayoutEffect(() => {
    if (!activeTab || showVersionHistoryDiff || retainedEditorTabRef.current !== shownTabId) {
      retainedEditorTabRef.current = null;
    }
    if (editorActive && activeTab?.fileType === 'markdown') retainedEditorTabRef.current = activeTab.id;
  }, [activeTab?.id, activeTab?.fileType, editorActive, showVersionHistoryDiff, shownTabId]);

  // An editor parked behind Reading retains its state, but it cannot be an
  // active controller for extension commands or document-level shortcuts.
  useEffect(() => {
    setActiveEditorHandle(editorActive ? editorRef.current : null, editorActive ? shownTabId : null);
    return () => setActiveEditorHandle(null);
  }, [editorActive, shownTabId]);

  // Capture the outgoing source line at the store transition, while its
  // surface is still visible. The destination may mount a frame later.
  useLayoutEffect(() => {
    if (!shownTabId || activeTab?.fileType !== 'markdown' || showVersionHistoryDiff || presentationMode) return;
    return useEditorStore.subscribe((next, previous) => {
      if (next.activeTabId !== shownTabId || previous.activeTabId !== shownTabId) {
        pendingModeAnchorRef.current = null;
        anchorGenerationRef.current++;
        return;
      }
      if (next.viewMode === previous.viewMode) return;
      const readingHandoff = pendingModeAnchorRef.current;
      const keepReadingHandoff = readingHandoff?.mode === 'preview' && readingHandoff.generation === anchorGenerationRef.current;
      pendingModeAnchorRef.current = null;
      const generation = ++anchorGenerationRef.current;
      let anchor: ReadingAnchor | undefined;
      if (next.viewMode === 'preview' && (previous.viewMode === 'edit' || previous.viewMode === 'live')) {
        const view = getEditorView();
        if (view) anchor = editorReadingAnchor(view);
      } else if (previous.viewMode === 'preview' && (next.viewMode === 'edit' || next.viewMode === 'live')) {
        const body = previewBodyRef.current;
        // A return without reader input keeps the editor's exact position,
        // including when a short preview cannot scroll to that line.
        anchor = keepReadingHandoff ? readingHandoff : body ? previewReadingAnchor(body) : undefined;
      }
      if (anchor) pendingModeAnchorRef.current = { ...anchor, tabId: shownTabId, mode: next.viewMode, generation };
    });
  }, [activeTab?.fileType, getEditorView, presentationMode, showVersionHistoryDiff, shownTabId]);

  useEffect(() => {
    const anchor = pendingModeAnchorRef.current;
    if (!anchor || anchor.tabId !== shownTabId || anchor.mode !== shownViewMode) return;
    const clear = () => {
      if (anchor === pendingModeAnchorRef.current) pendingModeAnchorRef.current = null;
    };
    const isCurrent = () => anchor.generation === anchorGenerationRef.current && useEditorStore.getState().activeTabId === anchor.tabId;
    return runDocLineJumpRetry({
      tryApply: () => {
        if (!isCurrent() || useEditorViewStateStore.getState().pendingDocLineJump?.path === activeTab?.path) return true;
        if (anchor.mode === 'preview') return scrollPreviewToDocLine(anchor.line, { offsetY: anchor.offsetY, isCurrent });
        const view = getEditorView();
        if (!view || !editorActive) return false;
        const doc = view.state.doc;
        const line = doc.line(Math.min(anchor.line, doc.lines));
        // Preserve an existing selection on the same source line.
        const keepSelection = doc.lineAt(view.state.selection.main.head).number === line.number;
        const yMargin = Math.min(anchor.offsetY, Math.max(0, view.scrollDOM.clientHeight - 1));
        view.dispatch({
          selection: keepSelection ? undefined : { anchor: line.from },
          effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin }),
        });
        return true;
      },
      timeoutMs: DOC_LINE_JUMP_WAIT_MS,
      onApplied: () => { if (anchor.mode !== 'preview') clear(); },
      onGiveUp: clear,
    });
  }, [activeTab?.path, editorActive, getEditorView, shownTabId, shownViewMode]);

  // ── In-document find (spec 5.3), shared by editor + preview ──────────────
  // One FindBar over the whole content area — ⌘F is the ONLY entry point
  // (the editor's old CodeMirror search bar is deleted). Visibility is
  // per-tab (findUiStore). Jump routing by what is on screen: a visible
  // markdown preview → docLineNavBridge (the ACTIVE MarkdownPreview mounts
  // the target line's windowed chunk first, then runs the reveal + walk —
  // far targets used to resolve to the closest OLD mounted block, which is
  // why every jump landed somewhere different on large docs; the direct
  // navigateToDocLine call stays as the no-claim fallback); editor-only →
  // land the editor cursor + scroll (selection spans the match). Editor
  // matches are mirrored as decorations via findMarks below.
  const activeTabIdForFind = activeTab?.id;
  const findOpen = useFindUiStore((s) => (activeTabIdForFind ? !!s.openByTab[activeTabIdForFind] : false));
  // Eligibility: markdown keeps its all-modes eligibility (the preview-jump
  // branch below needs it); any tab whose CURRENT mode renders the host
  // CodeMirror pane — edit mode via showCodeMirror, or a split whose left
  // side is the shell editor via showCodeMirrorInSplit — is eligible too,
  // because everything below the gate (findInDoc / findMarks decorations /
  // editor jump routing) is editor-generic. A code tab in preview mode
  // (CodeFileViewer) has no editor on screen → not eligible, ⌘F stays a
  // no-op there (unchanged, intended). Pure predicate → findEligibility.ts
  // (unit-tested there without mounting WorkArea).
  const findEligible = isFindEligible({
    hasActiveTab: !!activeTab,
    fileType: activeTab?.fileType,
    showCodeMirror,
    showCodeMirrorInSplit,
    showVersionHistoryDiff,
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
      if (!findEligible) return;
      // Vault search is Cmd+Shift+F; modal layers / focus views own their keys.
      if (useSearchStore.getState().isOpen || useCommandPaletteStore.getState().isOpen) return;
      if (document.querySelector('.md-code-focus-overlay, .image-lightbox, .presentation-overlay')) return;
      // Markmap preview hides the markdown body — find jumps would dead-end,
      // so ⌘F falls through. Checked at event time: the pane's markmap
      // toggle doesn't re-render WorkArea, so a render-time read goes stale.
      if (document.querySelector('[data-markmap="on"]:not([data-preview-hidden])')) return;
      e.preventDefault();
      if (activeTabIdForFind) useFindUiStore.getState().open(activeTabIdForFind);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [activeTabIdForFind, findEligible]);
  // Drop the tab's entry when it goes away (tab closed / pane evicted).
  useEffect(() => () => {
    if (activeTabIdForFind) useFindUiStore.getState().close(activeTabIdForFind);
  }, [activeTabIdForFind]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleFindNavigate = useCallback((line: number, match?: { colStart: number; colEnd: number }) => {
    const container = previewBodyRef.current;
    // The preview branch is markdown-only: docLineNavBridge /
    // navigateToDocLine walk `data-source-line` nodes that only the markdown
    // preview renders. Non-markdown split types (e.g. unsupported-text in
    // split) can have a preview pane on screen beside the shell editor —
    // their jumps must land in the editor branch regardless.
    if (activeTab?.fileType === 'markdown' && container && showPreview) {
      // Bridge first: the active MarkdownPreview mounts the target line's
      // chunk (large windowed docs) before the reveal + walk. Falls back to
      // the direct DOM path when no preview claimed the bridge (non-chunked
      // hosts, pane parked mid-transition).
      if (!scrollPreviewToDocLine(line)) navigateToDocLine(container, line, { flash: false });
    } else {
      // focus:false — the find input must keep focus so typing continues
      // in the query field (the selection still moves + scrolls, spanning
      // the matched text).
      scrollEditorToLine(line, { focus: false, colStart: match?.colStart, colEnd: match?.colEnd });
    }
  }, [activeTab?.fileType, showPreview, scrollEditorToLine]);

  // ── Global-search open-jump (pendingDocLineJump consumer) ───────────────
  // GlobalSearchPanel's result click opens the file, then writes the slot
  // (path-keyed); this effect consumes it while a tab whose path matches is
  // on screen, routing like handleFindNavigate above: a visible markdown
  // preview → the bridge scroller (a true return means the jump is in the
  // scroller's hands — it owns chunk-mount AND parse timing internally),
  // otherwise the editor with a selection spanning the matched text. focus:
  // true — there is no find input to keep focus in. One deliberate extra
  // guard the find route doesn't need: markmap-on counts as "preview not
  // visible" (the ⌘F entry gate refuses that state; this effect has no
  // entry gate, so it must self-guard — see the tryApply comment). The target
  // may not exist yet (skeleton flip, preview claim, editor mount), so the
  // attempt retries on rAF capped by DOC_LINE_JUMP_WAIT_MS; on give-up the
  // slot is consumed anyway so a stale line never re-fires on a later open
  // (bounded staleness — the cap also bounds the version-history diff view,
  // where neither an editor nor a preview is rendered). Path-keyed: when the
  // active tab moves away mid-retry the effect re-runs and cancels the loop
  // WITHOUT consuming — a later activation of a matching tab re-arms it.
  const pendingDocLineJump = useEditorViewStateStore((s) => s.pendingDocLineJump);
  useEffect(() => {
    const jump = pendingDocLineJump;
    if (!jump || !activeTab) return;
    if (jump.path !== activeTab.path) return;
    // Capture the routing fields as values: the tab OBJECT changes identity
    // on every content keystroke, which must not restart the retry loop (or
    // its cap). The deps below re-run the effect when the fields change.
    const fileType = activeTab.fileType;
    return runDocLineJumpRetry({
      tryApply: () => {
        // Fresh ref reads per attempt (findBar parity: markdown + visible
        // preview + present container → the preview branch; refs may land a
        // frame after this effect first ran).
        // Markmap-on hides the markdown body (the pane stays mounted and
        // still claims the bridge, so the scroller would silently scroll a
        // display:none container) — the same DOM state the ⌘F gate refuses.
        // Checked per attempt: the pane's markmap toggle doesn't re-render
        // WorkArea, so a render-time read would go stale. Use the visible
        // editor if one exists, otherwise let the bounded retry give up.
        if (fileType === 'markdown' && showPreview && previewBodyRef.current
          && !document.querySelector('[data-markmap="on"]:not([data-preview-hidden])')) {
          return scrollPreviewToDocLine(jump.line);
        }
        const view = editorRef.current?.getView();
        if (!view || !editorVisible) return false;
        scrollEditorToLine(jump.line, { focus: true, colStart: jump.colStart, colEnd: jump.colEnd });
        return true;
      },
      timeoutMs: DOC_LINE_JUMP_WAIT_MS,
      onApplied: () => useEditorViewStateStore.getState().consumeDocLineJump(),
      onGiveUp: () => useEditorViewStateStore.getState().consumeDocLineJump(),
    });
  }, [pendingDocLineJump, activeTab?.id, activeTab?.path, activeTab?.fileType, editorVisible, showPreview, scrollEditorToLine]); // eslint-disable-line react-hooks/exhaustive-deps

  // Editor-side match highlighting (⌘F): the FindBar reports its matches +
  // current index; they flow to the CodeMirror editor as mark decorations
  // (all matches tinted, current one stronger) through the EditorPane →
  // FolynEditor prop chain. null = no marks (query cleared / bar closed) —
  // the dispatch effect clears the decorations.
  const [findMarks, setFindMarks] = useState<Array<{ line: number; colStart: number; colEnd: number; current: boolean }> | null>(null);
  const handleFindMatches = useCallback((marks: Array<{ line: number; colStart: number; colEnd: number; current: boolean }> | null) => {
    setFindMarks(marks);
  }, []);
  // 预览侧词级高亮的查找词：从 marks[0] 的源文本切片得到（marks 与
  // findInDoc 同为大小写不敏感，DOM 标记语义一致）。marks 为 null（关闭
  // /清空）时查找词也为 null → 预览清除全部 <mark>。
  const findText = useMemo(() => {
    if (!findMarks || findMarks.length === 0 || !activeTab) return null;
    const m = findMarks[0];
    const line = activeTab.content.split('\n')[m.line - 1] ?? '';
    const text = line.slice(m.colStart, m.colEnd);
    return text.length > 0 ? text : null;
  }, [findMarks, activeTab]);

  // Spec 6.2 — close-others with the same dirty/auto-save protection as a
  // single close (each closed tab goes through closeTabWithSnapshot).
  const closeOthersWithSnapshot = useCallback((tabId: string) => {
    const state = useEditorStore.getState();
    for (const tab of state.tabs) {
      if (tab.id === tabId || tab.pinned) continue;
      closeTabWithSnapshot(tab.id);
    }
  }, []);

  const togglePin = useCallback((tabId: string) => {
    togglePinAction(tabId);
  }, [togglePinAction]);

  // Spec 6.2 — 最近使用标签页快速切换: Ctrl+Tab steps the MRU ring forward
  // (Ctrl+Shift+Tab backward). Cmd+Tab on macOS is OS-reserved and never
  // reaches the page, so the modifier is strictly ctrlKey. Skip when a
  // text field owns the keystroke (find input) or an overlay is up.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      e.preventDefault();
      stepMru(e.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepMru]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-bg relative" onWheelCapture={invalidateModeAnchor} onTouchStartCapture={invalidateModeAnchor} onPointerDownCapture={invalidateModeAnchor} onKeyDownCapture={invalidateModeAnchor}>
      {/* File tabs — hidden in focus mode so only the editor/preview shows */}
      {tabs.length > 0 && !focusMode && (
        <TabBar
          previewActionsRef={setPreviewActionsTarget}
          tabs={tabs}
          mruOrder={mruOrder}
          activeTabId={activeTabId}
          onSelectTab={setActiveTab}
          onCloseTab={closeTabWithSnapshot}
          onCloseOthers={closeOthersWithSnapshot}
          onTogglePin={togglePin}
        />
      )}

      {/* Content area */}
      {/* The content row contains the outline and both split panes. The
          split resizer measures the width to the right of the outline. */}
      <div className="flex-1 flex overflow-hidden relative" ref={splitContainerRef}>

      {showSkeleton && <FileLoadingView label={t('shell:workArea.loading')} />}

      {tabs.length === 0 ? (
        showSessionsEvidence ? (
          // Saved-evidence fallback (slice 6): the live source is gone — the
          // frozen capture from the vault is the basis. Back returns to the
          // list (the sidebar stays mounted either way).
          <EvidenceViewer record={sessionsEvidence!.record} onBack={closeEvidence} />
        ) : showSessionsDetail ? (
          // One open external conversation, full work-area width.
          <SessionDetailView />
        ) : activePanel === 'knowledge' ? (
          // Knowledge workbench (reading workbench layout): four pages in the
          // main area while the sidebar owns topic navigation + 待处理 entries.
          // No file tab ever gets activity === 'knowledge' (detectActivity is
          // always 'files'), so this branch only replaces the empty state.
          <KnowledgeWorkbench />
        ) : activePanel === 'files' ? (
          // PRD 11-28 — the Files panel gets a full empty state (logo + the
          // open picker + the demo example) instead of one gray line.
          <WorkAreaEmptyState />
        ) : (
          <div className="flex-1 flex items-center justify-center text-t3 text-[13px] select-none">
            {t(`shell:workArea.empty.${activePanel === 'calendar' ? 'calendar' : 'files'}`)}
          </div>
        )
      ) : showVersionHistoryDiff ? (
        // ponytail: editor area swapped for the version-history content view.
        // Renders in place of CodeMirror / custom editor / preview split so
        // the snapshot content gets the full editor canvas. The side panel
        // still owns the snapshot list.
        <VersionHistoryContentView />
      ) : (<>

      {/* The outline is the leftmost pane and shares the content row with
          the editor and preview, so its width changes resize both panes. */}
      {(showPreview || markdownLive) && activeTab?.fileType === 'markdown' && (
        <OutlineSidebar
          panelRef={outlineRef}
          content={activeTab.content}
          previewBodyRef={previewBodyRef}
          getEditorView={markdownLive ? getEditorView : undefined}
          minAreaWidth={shownViewMode === 'split' ? 1280 : 1040}
          onHeadingClick={handleOutlineHeadingClick}
        />
      )}

      {/* Shell-editor (CodeMirror) pane — either the active edit/source mode,
          or the left side of a split. */}
      {(editorVisible || retainMarkdownEditor) && (
        <EditorPane
          ref={editorRef}
          activeTab={activeTab}
          onContentChange={updateTabContent}
          onSave={saveFile}
          active={editorVisible}
          markdownLive={markdownLive}
          fullscreen={liveFullscreen}
          externalContentVersion={externalContentVersion}
          showLineNumbers={showLineNumbers}
          tabSize={settingsTabSize}
          wrapColumn={wrapColumn}
          editorFont={editorFont}
          editorFontSize={editorFontSize}
          findMarks={findMarks}
          style={showSplit ? { flexGrow: editorFlex, flexBasis: 0 } : undefined}
        />
      )}

      {/* Inline component editor (full area) — e.g. Excalidraw / rich-text,
          or the left side of a split when the provider's edit mode is a custom
          component. border-r border-brd mirrors EditorPane's divider. */}
      {(inlineMode || inlineEditorInSplit) && activeTab && (inlineMode ?? inlineEditorInSplit)?.component && (
        <div
          className={`flex-1 flex flex-col overflow-hidden editor-${handler?.id} ${showSplit ? 'border-r border-brd' : ''}`}
          style={showSplit ? { flexGrow: editorFlex, flexBasis: 0 } : undefined}
        >
          {(() => {
            const InlineEditor = (inlineMode ?? inlineEditorInSplit)!.component!;
            return (
              <InlineEditor
                key={`${activeTab.id}-${externalContentVersion}`}
                content={activeTab.content}
                tabId={activeTab.id}
                filePath={activeTab.path}
                onChange={(content: string) => updateTabContent(activeTab.id, content)}
                onSave={() => markTabDirty(activeTab.id, false)}
                vaultRoot={vaultRoot}
                mode={viewMode}
                readonly={false}
                signal={neverAborts}
              />
            );
          })()}
        </div>
      )}

      {/* The editor border draws the line. The drag target overlaps both
          panes and highlights that same pixel on hover. */}
      {showSplitResizer && (
        <div
          className="shrink-0 w-[6px] cursor-col-resize -mx-[3px] group relative z-10"
          onMouseDown={() => {
            splitDragging.current = true;
            document.body.style.cursor = 'col-resize';
            document.documentElement.classList.add('is-resizing');
          }}
        >
          <div className="absolute inset-y-0 left-[2px] w-px bg-transparent transition-[background] duration-[140ms] group-hover:bg-acc group-hover:opacity-30" />
        </div>
      )}

      {/* Render only the active web tab - webviews are cached at module level */}
      {activeTab && activeTab.fileType === 'web' && (() => {
        const webMode = getMode(getHandlerById('web'), 'edit');
        const WebComp = webMode?.kind === 'component' ? webMode.component : undefined;
        return WebComp ? (
          <div className="flex-1 flex flex-col overflow-hidden editor-web">
            <WebComp
              content={activeTab.content}
              tabId={activeTab.id}
              filePath={activeTab.path}
              onChange={(content: string) => updateTabContent(activeTab.id, content)}
              onSave={() => markTabDirty(activeTab.id, false)}
            />
          </div>
        ) : null;
      })()}

      {/* Preview panes — the preview-mode component (cursor-sync wrapper).
          The shown tab's pane plus the panes of recently shown tabs, kept
          mounted and hidden so iframes (HTML, PDF and other extension
          viewers) keep their document and inner scroll across tab switches.
          Keyed by tab and rendered in tab order: React never moves a kept
          node, and moving an iframe in the DOM would reload it. */}
      <PreviewActionsContext.Provider value={previewActionsTarget}>
      {previewTabs.map((tab) => {
        const shown = tab.id === activeTab?.id && showPreview;
        const mode = shown ? shownViewMode : (tab.viewMode ?? getDefaultMode(getHandlerById(tab.fileType)) ?? viewMode);
        // Narrow the loosely-typed mode component to PreviewProps (preview
        // components implement it at runtime; the SDK keeps the mode
        // component loosely-typed to avoid a React dep).
        const Comp = (shown ? previewMode : previewModeOf(getHandlerById(tab.fileType), mode))?.component as unknown as ComponentType<PreviewProps> | undefined;
        if (!Comp) return null;
        return (
          <PreviewPane
            key={tab.id}
            ref={shown ? previewBodyRef : undefined}
            active={shown}
            restoreScroll={!(shown && pendingModeAnchorRef.current?.mode === 'preview')}
            activeTab={tab}
            Preview={Comp}
            vaultRoot={vaultRoot}
            viewMode={mode}
            previewFlex={previewFlex}
            onChange={(content) => setContentExternal(tab.id, content)}
            onHeadingClick={shown && shownViewMode === 'split' ? scrollEditorToLine : undefined}
            findText={shown ? findText : null}
          />
        );
      })}
      </PreviewActionsContext.Provider>

      {/* In-document find (spec 5.3) — the ONE shared find bar, editor and
          preview alike. Floats over the content area (above whatever mode is
          on screen); ⌘F is its only entry point. */}
      {findOpen && findEligible && activeTab && (
        <FindBar
          content={activeTab.content}
          tabId={activeTab.id}
          initialQuery={useFindUiStore.getState().queryByTab[activeTab.id]}
          docKind={activeTab.fileType === 'markdown' ? 'markdown' : 'text'}
          onNavigate={handleFindNavigate}
          onMatchesChange={handleFindMatches}
          onClose={() => {
            useFindUiStore.getState().close(activeTab.id);
            // Editor mode: the bar took focus from the editor on open —
            // hand it back so Esc drops the user straight into editing.
            // Also clears the editor's match marks (empty dispatch below).
            setFindMarks(null);
            if (!showPreview) editorRef.current?.getView()?.focus();
          }}
          elevated={liveFullscreen}
        />
      )}

      {commentable && commentsPanelOpen && showPreview && activeTab && (
        <CommentPanel docPath={activeTab.path} />
      )}

      {commentablePath && showPreview && !commentsPanelOpen && activeTab?.fileType === 'markdown' && (
        <div className="absolute right-3 top-2 z-20">
          <CommentPanelButton docPath={commentablePath} />
        </div>
      )}

      </>)}
      </div>{/* end content area */}

      {/* Version-history side panel (PR3). Mounts as an absolute overlay on
          the right edge of the work area so it covers all editor types
          (CodeMirror + custom) uniformly — single mount point, no per-type
          integration. Visibility gated by useEditorViewStateStore; the panel
          itself no-ops when the active tab is not a Versionable File. */}
      <VersionHistoryPanel activeTab={activeTab} />

      {/* Presentation mode (演示模式) — fixed fullscreen overlay above the
          whole work area. Entry: command palette / preview toolbar / rebindable
          shortcut (default Cmd/Ctrl+Shift+F5). Esc exits. Reading mode gets the
          read-only deck; LIVE mode presents the fullscreen editor pane itself
          (PRD §13.2) and skips this overlay entirely. */}
      {presentationMode && activeTab?.fileType === 'markdown' && !markdownLive && (
        <PresentationOverlay
          content={activeTab.content}
          filePath={activeTab.path}
          vaultRoot={vaultRoot}
        />
      )}
      <CommentFloatingUi />
      <CommentReviewModal />
    </div>
  );
}

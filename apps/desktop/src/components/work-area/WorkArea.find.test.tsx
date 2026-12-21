// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';
import { WorkArea } from './WorkArea';
import { useEditorStore, type FileTab, type ViewMode } from '@/store/editorStore';
import { useFindUiStore } from '@/store/findUiStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { getActiveEditorHandleFor } from '@/services/editorHandleRegistry';

// WorkArea's module graph is jsdom-hostile at module-eval (excalidraw runs
// canvas code on import; the registry pulls every file type). The same mock
// set every other work-area/markdown test uses keeps the graph loadable —
// what IS under test is the ⌘F eligibility gate + FindBar wiring, not the
// editor internals.

// Controllable EditorView stand-in for the doc-line-jump editor route
// (pendingDocLineJump): FolynEditor forwards a handle whose getView()
// returns this — scrollEditorToLine's real CodeMirror calls (focus /
// dispatch with a selection + scrollIntoView effect) become assertable
// without CodeMirror in jsdom. A retained DOM marker makes remounts visible.
// doc.line(l) → { from: (l−1)·21, length: 20 } keeps the line math simple.
const { fakeEditorView } = vi.hoisted(() => {
  const dispatch = vi.fn();
  const focus = vi.fn();
  return {
    fakeEditorView: {
      dispatch,
      focus,
      scrollDOM: document.createElement('div'),
      documentTop: 0,
      lineBlockAt: () => ({ top: 0, from: 0 }),
      lineBlockAtHeight: () => ({ from: 0 }),
      state: {
        selection: { main: { head: 0 } },
        doc: { lines: 100, line: (l: number) => ({ from: (l - 1) * 21, length: 20, number: l }), lineAt: () => ({ number: 1 }) },
      },
    },
  };
});
// The doc-line bridge's preview-side entry is the preview-route boundary:
// mock it to control whether the preview target is claimable (true = the
// scroller took the jump, false = nobody claimed it).
const { scrollPreviewToDocLineMock } = vi.hoisted(() => ({
  scrollPreviewToDocLineMock: vi.fn(() => false),
}));
vi.mock('@/components/file-types/markdown/docLineNavBridge', () => ({
  scrollPreviewToDocLine: (line: number) => scrollPreviewToDocLineMock(line),
  // The real MarkdownPreview (mounted by the presentation deck tests below)
  // claims the doc-line bridge on mount; a no-op claim/release keeps that
  // path inert while scrollPreviewToDocLine stays controllable.
  claimDocLineScroller: () => ({}),
  releaseDocLineScroller: () => {},
}));
vi.mock('@/editor/EditorView', async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import('react');
  return {
    FolynEditor: forwardRef((_props: Record<string, unknown>, ref: { current: unknown }) => {
      useImperativeHandle(ref, () => ({
        getView: () => fakeEditorView,
        getScrollDOM: () => null,
        replaceContent: () => {},
      }));
      return createElement('div', { 'data-testid': 'work-area-editor' });
    }),
  };
});
vi.mock('../file-types/web/WebViewer', () => ({ hideAllWebviews: vi.fn() }));
vi.mock('../file-types/excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));
// The markmap render path (markmap-view) needs a real browser. The clear-
// effect tests below only assert the markmap FLAG routing, not the canvas.
vi.mock('../file-types/markmap/MarkmapCanvas', () => ({ MarkmapCanvas: () => null }));

// Mini registry with the real semantics the render gates rely on:
// getSupportedModes drops `hidden` modes, getDefaultMode falls back to the
// first mode, getMode finds by id (hidden or not).
interface MockMode {
  id: string;
  kind: string;
  hidden?: boolean;
  component?: () => null;
  split?: { left: string; right: string };
}
interface MockHandler { id: string; defaultMode?: string; modes: MockMode[] }
const handlers: Record<string, MockHandler> = {};
vi.mock('../file-types/registry', () => ({
  getHandlerById: (id: string) => handlers[id],
  getSupportedModes: (h: MockHandler) => h?.modes.filter((m) => !m.hidden).map((m) => m.id) ?? [],
  getDefaultMode: (h: MockHandler) => h?.defaultMode ?? h?.modes[0]?.id,
  getMode: (h: MockHandler, id: string) => h?.modes.find((m) => m.id === id),
}));

function DummyPreview() { return null; }

// jsdom ceiling: no Web Animations API. WorkArea's skeleton→content reveal
// calls container.animate(...) once MIN_SKELETON_MS (100ms) elapses inside
// waitFor; the effect cleanup only uses .cancel(). (Real-browser contract
// is the WAAPI; asserting the reveal animation itself is out of scope.)
beforeAll(() => {
  Element.prototype.animate = (() => ({ cancel: () => {} })) as unknown as typeof Element.prototype.animate;
});

// The three providers whose mode shapes matter for the gate (mirrors the
// real handlers): code = edit(shell-editor)/preview(component);
// markdown = preview/live/edit; unsupported-text = preview(component) with
// a split whose left is the HIDDEN shell-editor edit mode.
handlers.code = {
  id: 'code',
  defaultMode: 'edit',
  modes: [
    { id: 'edit', kind: 'shell-editor' },
    { id: 'preview', kind: 'component', component: DummyPreview },
  ],
};
handlers.markdown = {
  id: 'markdown',
  defaultMode: 'preview',
  modes: [
    { id: 'preview', kind: 'component', component: DummyPreview },
    { id: 'live', kind: 'shell-editor' },
    { id: 'edit', kind: 'shell-editor' },
  ],
};
handlers['unsupported-text'] = {
  id: 'unsupported-text',
  defaultMode: 'preview',
  modes: [
    { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
    { id: 'preview', kind: 'component', component: DummyPreview },
    { id: 'edit', kind: 'shell-editor', hidden: true },
  ],
};

function tab(id: string, fileType: string, content: string, viewMode?: ViewMode): FileTab {
  return {
    id, name: `${id}.txt`, path: `/vault/${id}.txt`, content, isDirty: false, fileType, activity: 'files',
    // Saved per-tab mode (what a manual mode switch persists). Without it
    // WorkArea's reconcile effect falls back to the handler's defaultMode,
    // which is 'edit' for code — the preview-mode cases below need the tab's
    // own saved mode, exactly like a user who switched modes in the UI.
    ...(viewMode ? { viewMode } : {}),
  };
}

/** The shown tab trails activeTabId by a rAF + timeout(0) (skeleton paint). */
async function flushShownTab() {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => setTimeout(r, 0));
  });
}

function pressCmdF() {
  fireEvent.keyDown(document, { key: 'f', metaKey: true });
}

beforeEach(() => {
  useEditorStore.setState({
    tabs: [], activeTabId: null, mruOrder: [], viewMode: 'split',
    activePanel: 'files', isFileLoading: false,
  });
  useFindUiStore.setState({ openByTab: {}, queryByTab: {} });
  useEditorViewStateStore.setState({ markmapMode: false, presentationMode: false });
});
afterEach(cleanup);

it('parks the same Markdown editor during a reading round trip', async () => {
  useEditorStore.setState({
    tabs: [tab('review', 'markdown', '# Review', 'live')], activeTabId: 'review', viewMode: 'live',
  });
  scrollPreviewToDocLineMock.mockReturnValue(true);
  fakeEditorView.dispatch.mockClear();
  const { getByTestId } = render(createElement(WorkArea));
  await flushShownTab();
  const editor = getByTestId('work-area-editor');
  expect(getActiveEditorHandleFor('review')).not.toBeNull();

  act(() => useEditorStore.getState().setViewMode('preview'));
  expect(getByTestId('work-area-editor')).toBe(editor);
  expect(getActiveEditorHandleFor('review')).toBeNull();

  act(() => useEditorStore.getState().setViewMode('live'));
  expect(getByTestId('work-area-editor')).toBe(editor);
  expect(getActiveEditorHandleFor('review')).not.toBeNull();
  expect(fakeEditorView.dispatch).toHaveBeenCalledWith(expect.objectContaining({ selection: undefined, effects: expect.anything() }));
});

describe('WorkArea ⌘F find eligibility', () => {
  it('code tab in edit mode: ⌘F opens the shared FindBar; text rows show line-only context', async () => {
    useEditorStore.setState({
      tabs: [tab('c1', 'code', 'alpha\nbeta alpha\ngamma')], activeTabId: 'c1', viewMode: 'edit',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    pressCmdF();
    const input = document.querySelector('.md-find-input') as HTMLInputElement | null;
    expect(input).toBeTruthy();

    fireEvent.change(input!, { target: { value: 'alpha' } });
    await waitFor(() => expect(document.querySelectorAll('.md-find-item').length).toBe(2));
    // docKind='text': no 「文档开头」 breadcrumb — just the line number.
    const ctxs = Array.from(document.querySelectorAll('.md-find-ctx')).map((el) => el.textContent);
    expect(ctxs).toEqual(['1 行', '2 行']);
  });

  it('code tab in preview mode (CodeFileViewer, no editor on screen): ⌘F is a no-op', async () => {
    useEditorStore.setState({
      tabs: [tab('c2', 'code', 'alpha', 'preview')], activeTabId: 'c2', viewMode: 'preview',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    pressCmdF();
    expect(document.querySelector('.md-find-bar')).toBeNull();
    // The store confirms no open state was recorded for the tab.
    expect(useFindUiStore.getState().openByTab['c2']).toBeUndefined();
  });

  it('markdown tab keeps ⌘F in preview mode (all-modes eligibility unchanged)', async () => {
    useEditorStore.setState({
      tabs: [tab('m1', 'markdown', '# 标题\n苹果', 'preview')], activeTabId: 'm1', viewMode: 'preview',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    pressCmdF();
    expect(document.querySelector('.md-find-input')).toBeTruthy();
  });

  it('unsupported-text in split (hidden shell-editor left pane) is eligible', async () => {
    useEditorStore.setState({
      tabs: [tab('u1', 'unsupported-text', 'alpha', 'split')], activeTabId: 'u1', viewMode: 'split',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    pressCmdF();
    expect(document.querySelector('.md-find-input')).toBeTruthy();
  });
});

describe('WorkArea global-search open-jump (pendingDocLineJump consumer)', () => {
  beforeEach(() => {
    useEditorViewStateStore.setState({ pendingDocLineJump: null });
    scrollPreviewToDocLineMock.mockReset();
    scrollPreviewToDocLineMock.mockImplementation(() => false);
    fakeEditorView.dispatch.mockClear();
    fakeEditorView.focus.mockClear();
  });

  it('markdown preview route: routes the jump to the bridge scroller and consumes the slot', async () => {
    useEditorStore.setState({
      tabs: [tab('m1', 'markdown', '# 标题\n正文', 'preview')], activeTabId: 'm1', viewMode: 'preview',
    });
    // The active MarkdownPreview would claim the bridge and take the line —
    // here the mock stands in for "the scroller took the jump".
    scrollPreviewToDocLineMock.mockImplementation(() => true);
    render(createElement(WorkArea));
    await flushShownTab();

    act(() => {
      useEditorViewStateStore.getState().requestDocLineJump('/vault/m1.txt', 2, 0, 4);
    });

    expect(scrollPreviewToDocLineMock).toHaveBeenCalledWith(2);
    // Applied on the first synchronous attempt — no retry churn.
    expect(scrollPreviewToDocLineMock).toHaveBeenCalledTimes(1);
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
    // The editor route must stay untouched in preview mode.
    expect(fakeEditorView.dispatch).not.toHaveBeenCalled();
  });

  it('markdown edit route: scrolls the editor with a match-spanning selection, focuses it, consumes the slot', async () => {
    useEditorStore.setState({
      tabs: [tab('m2', 'markdown', '# 标题\n正文内容', 'edit')], activeTabId: 'm2', viewMode: 'edit',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    act(() => {
      // Line 2 with match columns 2..5 → fakeView line 2 = { from: 21, length: 20 }
      // → selection anchor 23, head 26.
      useEditorViewStateStore.getState().requestDocLineJump('/vault/m2.txt', 2, 2, 5);
    });

    expect(fakeEditorView.focus).toHaveBeenCalledTimes(1);
    expect(fakeEditorView.dispatch).toHaveBeenCalledTimes(1);
    expect(fakeEditorView.dispatch).toHaveBeenCalledWith(expect.objectContaining({
      selection: { anchor: 23, head: 26 },
    }));
    // No match columns would collapse the cursor at the line head instead.
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
    // The preview route must stay untouched in edit mode.
    expect(scrollPreviewToDocLineMock).not.toHaveBeenCalled();
  });

  it('path mismatch: the slot survives while another tab is shown, and re-arms on the matching tab', async () => {
    useEditorStore.setState({
      tabs: [tab('a', 'markdown', 'A content', 'preview'), tab('b', 'markdown', 'B content', 'preview')],
      activeTabId: 'a',
      viewMode: 'preview',
    });
    scrollPreviewToDocLineMock.mockImplementation(() => true);
    render(createElement(WorkArea));
    await flushShownTab();

    // A jump for tab B's file lands while tab A is shown — path-keyed: no
    // consumption (so the slot can fire when B actually comes up), no jump
    // on the wrong tab.
    act(() => {
      useEditorViewStateStore.getState().requestDocLineJump('/vault/b.txt', 1);
    });
    await flushShownTab();
    expect(scrollPreviewToDocLineMock).not.toHaveBeenCalled();
    expect(useEditorViewStateStore.getState().pendingDocLineJump?.path).toBe('/vault/b.txt');

    // Activating the matching tab re-arms the jump: the effect re-runs,
    // routes and consumes.
    act(() => {
      useEditorStore.setState({ activeTabId: 'b' });
    });
    await flushShownTab();
    expect(scrollPreviewToDocLineMock).toHaveBeenCalledWith(1);
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
  });

  it('unclaimable target gives up after the cap and consumes the slot (bounded staleness)', async () => {
    useEditorStore.setState({
      tabs: [tab('g1', 'markdown', 'content', 'preview')], activeTabId: 'g1', viewMode: 'preview',
    });
    // Neither route can apply — the bridge returns false (no preview
    // claimed it). This is the shape of the version-history diff view,
    // where neither an editor nor a preview pane is rendered at all.
    render(createElement(WorkArea));
    await flushShownTab();

    act(() => {
      useEditorViewStateStore.getState().requestDocLineJump('/vault/g1.txt', 3);
    });

    // Retried for the whole cap, then consumed — the slot never lingers.
    await waitFor(() => expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull(), {
      timeout: 4500,
    });
    expect(scrollPreviewToDocLineMock.mock.calls.length).toBeGreaterThan(2);
    // And it stops retrying after the give-up.
    const callsAtGiveUp = scrollPreviewToDocLineMock.mock.calls.length;
    await new Promise((r) => setTimeout(r, 120));
    expect(scrollPreviewToDocLineMock.mock.calls.length).toBe(callsAtGiveUp);
  });

  it('real-time editing routes search to the editor while a reading Markmap pane is parked', async () => {
    useEditorStore.setState({
      tabs: [tab('k1', 'markdown', 'line one\nline two', 'live')], activeTabId: 'k1', viewMode: 'live',
    });
    const markmapRoot = document.createElement('div');
    markmapRoot.setAttribute('data-markmap', 'on');
    markmapRoot.setAttribute('data-preview-hidden', '');
    document.body.appendChild(markmapRoot);
    try {
      render(createElement(WorkArea));
      await flushShownTab();

      act(() => {
        useEditorViewStateStore.getState().requestDocLineJump('/vault/k1.txt', 2, 5, 9);
      });

      // Editor branch: line 2 (from 21) + cols 5..9 → anchor 26, head 30.
      expect(fakeEditorView.dispatch).toHaveBeenCalledWith(expect.objectContaining({
        selection: { anchor: 26, head: 30 },
      }));
      expect(fakeEditorView.focus).toHaveBeenCalledTimes(1);
      expect(scrollPreviewToDocLineMock).not.toHaveBeenCalled();
      expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
    } finally {
      markmapRoot.remove();
    }
  });
});

describe('WorkArea markmap reset (markmap is strictly a reading-view state)', () => {
  // PRD §12: the Topbar markmap button enters markmap from live (flag first,
  // then the mode switch); WorkArea's clear effect resets the flag once the shown
  // mode leaves `preview` so live/source/split never carry a stale
  // highlighted state. Same harness as the find tests above.
  it('clears a stale markmap flag when the shown mode is live', async () => {
    useEditorStore.setState({
      tabs: [tab('m1', 'markdown', '# Doc', 'live')], activeTabId: 'm1', viewMode: 'live',
    });
    useEditorViewStateStore.setState({ markmapMode: true });

    render(createElement(WorkArea));
    await flushShownTab();

    expect(useEditorStore.getState().viewMode).toBe('live');
    expect(useEditorViewStateStore.getState().markmapMode).toBe(false);
  });

  it('keeps markmap ON while the shown mode is reading (preview)', async () => {
    useEditorStore.setState({
      tabs: [tab('m1', 'markdown', '# Doc', 'preview')], activeTabId: 'm1', viewMode: 'preview',
    });
    useEditorViewStateStore.setState({ markmapMode: true });

    render(createElement(WorkArea));
    await flushShownTab();

    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
  });

  it('enter-markmap (flag first, then mode switch) survives the clear effect', async () => {
    useEditorStore.setState({
      tabs: [tab('m1', 'markdown', '# Doc', 'live')], activeTabId: 'm1', viewMode: 'live',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    // Exactly what the Topbar's markmap button does from live mode.
    act(() => {
      useEditorViewStateStore.getState().setMarkmapMode(true);
      useEditorStore.getState().setViewMode('preview');
    });
    await flushShownTab();

    expect(useEditorStore.getState().viewMode).toBe('preview');
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
  });

  it('clears markmap when the user later leaves reading for source mode', async () => {
    useEditorStore.setState({
      tabs: [tab('m1', 'markdown', '# Doc', 'preview')], activeTabId: 'm1', viewMode: 'preview',
    });
    useEditorViewStateStore.setState({ markmapMode: true });
    render(createElement(WorkArea));
    await flushShownTab();

    act(() => { useEditorStore.getState().setViewMode('edit'); });
    await flushShownTab();

    expect(useEditorViewStateStore.getState().markmapMode).toBe(false);
  });
});

describe('WorkArea presentation routing (PRD §13.2 — live fullscreen editing)', () => {
  /** The EditorPane root (class "group/live …"): reached via the doc-surface. */
  function editorPaneRoot(): HTMLElement {
    const surface = document.querySelector<HTMLElement>('.doc-surface');
    const el = surface?.parentElement;
    if (!el) throw new Error('EditorPane root did not mount');
    return el;
  }

  it('live + presentation: the editor pane itself goes fullscreen — no deck overlay, no remount, handle stays active', async () => {
    useEditorStore.setState({
      tabs: [tab('p1', 'markdown', '# Deck\n\nbody', 'live')], activeTabId: 'p1', viewMode: 'live',
    });
    const { getByTestId } = render(createElement(WorkArea));
    await flushShownTab();

    const editorBefore = getByTestId('work-area-editor');
    expect(getActiveEditorHandleFor('p1')).not.toBeNull();
    expect(editorPaneRoot().classList.contains('fixed')).toBe(false);

    // Enter presentation from live mode (what the rail button / shortcut do).
    act(() => { useEditorViewStateStore.getState().setPresentationMode(true); });
    await flushShownTab();

    // The mounted editor pane IS the fullscreen surface…
    const root = editorPaneRoot();
    for (const cls of ['fixed', 'inset-0', 'z-[200]', 'bg-bg']) {
      expect(root.classList.contains(cls)).toBe(true);
    }
    // …not the read-only deck.
    expect(document.querySelector('.presentation-overlay')).toBeNull();
    expect(document.querySelector('.presentation-mode')).toBeNull();
    // No remount: same DOM node, still the active editor controller (find
    // routing / docLineJump / activeEditorHandle keep working).
    expect(getByTestId('work-area-editor')).toBe(editorBefore);
    expect(getActiveEditorHandleFor('p1')).not.toBeNull();

    // Exit restores the normal pane — again without a remount.
    act(() => { useEditorViewStateStore.getState().setPresentationMode(false); });
    await flushShownTab();
    expect(editorPaneRoot().classList.contains('fixed')).toBe(false);
    expect(getByTestId('work-area-editor')).toBe(editorBefore);
    expect(getActiveEditorHandleFor('p1')).not.toBeNull();
  });

  it('reading mode + presentation: still the read-only deck overlay (existing behavior preserved)', async () => {
    useEditorStore.setState({
      tabs: [tab('p2', 'markdown', '# Title', 'preview')], activeTabId: 'p2', viewMode: 'preview',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    act(() => { useEditorViewStateStore.getState().setPresentationMode(true); });
    await flushShownTab();

    // The deck mounts with BOTH classes: presentation-mode (CSS hooks) and
    // presentation-overlay (the ⌘F gate's query target — PRD §13.2 顺手修复).
    const deck = document.querySelector('.presentation-overlay');
    expect(deck).toBeTruthy();
    expect(deck?.classList.contains('presentation-mode')).toBe(true);
    expect(deck?.classList.contains('fixed')).toBe(true);
  });

  it('live fullscreen: ⌘F opens the find bar ABOVE the fullscreen layer (elevated)', async () => {
    useEditorStore.setState({
      tabs: [tab('p3', 'markdown', 'needle one\nneedle two', 'live')], activeTabId: 'p3', viewMode: 'live',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    act(() => { useEditorViewStateStore.getState().setPresentationMode(true); });
    await flushShownTab();

    pressCmdF();
    const bar = document.querySelector('.md-find-bar');
    expect(bar).toBeTruthy();
    expect(bar?.classList.contains('md-find-bar-elevated')).toBe(true);
    expect(useFindUiStore.getState().openByTab['p3']).toBe(true);
  });

  it('reading-mode deck: ⌘F is refused while the deck covers the work area (gate now actually matches)', async () => {
    useEditorStore.setState({
      tabs: [tab('p4', 'markdown', 'needle', 'preview')], activeTabId: 'p4', viewMode: 'preview',
    });
    render(createElement(WorkArea));
    await flushShownTab();

    act(() => { useEditorViewStateStore.getState().setPresentationMode(true); });
    await flushShownTab();
    expect(document.querySelector('.presentation-overlay')).toBeTruthy();

    // The gate queries .presentation-overlay — the class the deck root now
    // carries — so find no longer opens a bar buried under the deck.
    pressCmdF();
    expect(document.querySelector('.md-find-bar')).toBeNull();
    expect(useFindUiStore.getState().openByTab['p4']).toBeUndefined();
  });

  it('non-live presentation keeps the editor inactive (source-mode presentation deactivates the controller)', async () => {
    useEditorStore.setState({
      tabs: [tab('p5', 'markdown', 'content', 'edit')], activeTabId: 'p5', viewMode: 'edit',
    });
    render(createElement(WorkArea));
    await flushShownTab();
    expect(getActiveEditorHandleFor('p5')).not.toBeNull();

    act(() => { useEditorViewStateStore.getState().setPresentationMode(true); });
    await flushShownTab();

    // Not live → presentation shows the deck and the editor controller is
    // deactivated exactly as before (editorActive keeps its old semantics
    // outside live mode).
    expect(getActiveEditorHandleFor('p5')).toBeNull();
  });
});

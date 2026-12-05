// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';
import { WorkArea } from './WorkArea';
import { useEditorStore, type FileTab, type ViewMode } from '@/store/editorStore';
import { useFindUiStore } from '@/store/findUiStore';
import { useEditorViewStateStore } from '@/store/editorViewState';

// WorkArea's module graph is jsdom-hostile at module-eval (excalidraw runs
// canvas code on import; the registry pulls every file type). The same mock
// set every other work-area/markdown test uses keeps the graph loadable —
// what IS under test is the ⌘F eligibility gate + FindBar wiring, not the
// editor internals.

// Controllable EditorView stand-in for the doc-line-jump editor route
// (pendingDocLineJump): FolynEditor forwards a handle whose getView()
// returns this — scrollEditorToLine's real CodeMirror calls (focus /
// dispatch with a selection + scrollIntoView effect) become assertable
// without CodeMirror in jsdom. Renders null, exactly like the previous
// `FolynEditor: () => null` mock the find tests run under.
// doc.line(l) → { from: (l−1)·21, length: 20 } keeps the line math simple.
const { fakeEditorView } = vi.hoisted(() => {
  const dispatch = vi.fn();
  const focus = vi.fn();
  return {
    fakeEditorView: {
      dispatch,
      focus,
      state: { doc: { lines: 100, line: (l: number) => ({ from: (l - 1) * 21, length: 20 }) } },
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
}));
vi.mock('@/editor/EditorView', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    FolynEditor: forwardRef((_props: Record<string, unknown>, ref: { current: unknown }) => {
      useImperativeHandle(ref, () => ({
        getView: () => fakeEditorView,
        getScrollDOM: () => null,
        replaceContent: () => {},
      }));
      return null;
    }),
  };
});
vi.mock('../file-types/web/WebViewer', () => ({ getWebviewLabels: () => [] }));
vi.mock('../file-types/excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));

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
// markdown = edit/split/preview; unsupported-text = preview(component) with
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
  defaultMode: 'split',
  modes: [
    { id: 'edit', kind: 'shell-editor' },
    { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
    { id: 'preview', kind: 'component', component: DummyPreview },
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
});
afterEach(cleanup);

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

  it('markmap-on hides the preview body: split mode routes to the editor instead of a hidden scroller', async () => {
    useEditorStore.setState({
      tabs: [tab('k1', 'markdown', 'line one\nline two', 'split')], activeTabId: 'k1', viewMode: 'split',
    });
    // The pane's markmap toggle hides .prev-body via CSS while the
    // MarkdownPreview stays mounted (and would still claim the bridge in
    // the real app) — the shown pane root carries data-markmap="on". The
    // jump must NOT take that hidden-scroller route: split falls through
    // to the editor branch (visible selection), like the ⌘F gate refuses
    // find while markmap owns the pane.
    const markmapRoot = document.createElement('div');
    markmapRoot.setAttribute('data-markmap', 'on');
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

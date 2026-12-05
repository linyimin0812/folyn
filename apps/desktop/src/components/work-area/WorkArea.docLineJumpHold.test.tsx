// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, act, fireEvent } from '@testing-library/react';
import { createElement, StrictMode, type ComponentType } from 'react';
import { WorkArea } from './WorkArea';
import { useEditorStore, type FileTab } from '@/store/editorStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { MarkdownPreview } from '../file-types/markdown/MarkdownPreview';

// The regression suite for the global-search open-jump's REAL chain under
// React 18 StrictMode: GlobalSearchPanel's click → editorViewState's
// pendingDocLineJump slot → WorkArea's consumer → docLineNavBridge (REAL,
// not mocked here) → MarkdownPreview.scrollToSourceLine →
// headingNav.navigateToDocLine → walk → scrollIntoView.
//
// The bug this file pins: PreviewPane's restore layout effect holds
// `.prev-body`'s scrollTop for RESTORE_HOLD_MS (1500ms) at every pane
// activation. The jump lands 100–300ms into that window and the hold's
// next rAF drags the scroll back — the reader sees the top (or the parked
// pane's old position) instead of the matched line. Two activation paths
// clobber:
//   A. fresh open, dev only — StrictMode double-invokes the mount effect;
//      the first setup consumes the isMount signal (lastShownIdRef), so the
//      second misreads the same mount as a reshow and holds scrollTop=0.
//   B. parked re-show, prod too — activating an already-open tab is a legit
//      reshow, so the hold re-forces the parked scroll position.
// Rendering inside <StrictMode> is the ingredient every existing
// work-area test lacks (RTL `render` alone never double-invokes effects).

// ── Module-graph mocks (the WorkArea.find.test.tsx set, minus the
// docLineNavBridge mock — the real bridge must run) ──────────────────────

// Controllable EditorView stand-in: scenario B parks the markdown tab
// behind a code tab in EDIT mode, so EditorPane/FolynEditor mount. Renders
// null; the handle's getView() never needs a real CodeMirror here.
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
// MarkdownPreview's graph (CodeBlockWrapper) reads the AI config; keep the
// store out of the jsdom load (same mock every markdown preview test uses).
vi.mock('@/store/aiConfigStore', () => ({ useAiConfigStore: () => ({}) }));

// Mini registry with the real semantics the render gates rely on
// (getSupportedModes drops `hidden` modes, getDefaultMode falls back to the
// first mode, getMode finds by id). The export list is the union the graph
// imports now that the REAL MarkdownPreview loads: WorkArea/EditorPane use
// getHandlerById/getSupportedModes/getDefaultMode/getMode, MarkdownPreview
// and FileIcon use getHandlerByExtension/getModeComponent, editorStore uses
// listProviders, editorIoService uses usesShellEditor.
interface MockMode {
  id: string;
  kind: string;
  hidden?: boolean;
  component?: ComponentType<Record<string, unknown>>;
  split?: { left: string; right: string };
}
interface MockHandler { id: string; defaultMode?: string; modes: MockMode[] }
const handlers: Record<string, MockHandler> = {};
vi.mock('../file-types/registry', () => ({
  getHandlerById: (id: string) => handlers[id],
  getSupportedModes: (h: MockHandler) => h?.modes.filter((m) => !m.hidden).map((m) => m.id) ?? [],
  getDefaultMode: (h: MockHandler) => h?.defaultMode ?? h?.modes[0]?.id,
  getMode: (h: MockHandler, id: string) => h?.modes.find((m) => m.id === id),
  getHandlerByExtension: () => null,
  getModeComponent: () => null,
  listProviders: () => [],
  usesShellEditor: (h: MockHandler) => !!h?.modes?.some((m) => m.kind === 'shell-editor'),
}));

// The REAL MarkdownPreview renders markdown's preview mode: the jump must
// run the actual parse → stamp → walk chain, not a DummyPreview. The mock
// factory's closures dereference `handlers` at call time, so assigning the
// component here (after imports) reaches the registry consumers.
handlers.markdown = {
  id: 'markdown',
  defaultMode: 'split',
  modes: [
    { id: 'edit', kind: 'shell-editor' },
    { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
    { id: 'preview', kind: 'component', component: MarkdownPreview },
  ],
};
function DummyPreview() { return null; }
handlers.code = {
  id: 'code',
  defaultMode: 'edit',
  modes: [
    { id: 'edit', kind: 'shell-editor' },
    { id: 'preview', kind: 'component', component: DummyPreview },
  ],
};

// jsdom ceiling: no Web Animations API — WorkArea's skeleton→content reveal
// calls container.animate(...) inside waitFor.
beforeAll(() => {
  Element.prototype.animate = (() => ({ cancel: () => {} })) as unknown as typeof Element.prototype.animate;
});

// jsdom's native scrollIntoView is a no-op, so navigateToDocLine's landing
// is invisible. The walk calls scrollIntoView on the TARGET BLOCK; a real
// browser then scrolls the nearest scrollable ancestor — `.prev-body`. The
// sentinel reproduces exactly that: climb to the block's `.prev-body` and
// pin a sentinel scrollTop there, making the landing observable (and
// distinct from 0 and from the parked 999).
const realScrollIntoView = Element.prototype.scrollIntoView;
const JUMP_SENTINEL_SCROLL = 432;
beforeAll(() => {
  Element.prototype.scrollIntoView = function (this: HTMLElement) {
    const body = this.closest('.prev-body') as HTMLElement | null;
    (body ?? this).scrollTop = JUMP_SENTINEL_SCROLL;
  } as typeof Element.prototype.scrollIntoView;
});
afterAll(() => {
  Element.prototype.scrollIntoView = realScrollIntoView;
});

// Four blocks so the walk resolves a MIDDLE block (line 5 → "para three"),
// proving the walk keys on data-source-line rather than landing on the
// first block.
const DOC = '# one\n\npara two\n\npara three\n\npara four';

function mdTab(id: string): FileTab {
  return {
    id,
    name: `${id}.md`,
    path: `/vault/${id}.md`,
    content: DOC,
    isDirty: false,
    fileType: 'markdown',
    activity: 'files',
    viewMode: 'preview',
  };
}
function codeTab(id: string): FileTab {
  return {
    id,
    name: `${id}.txt`,
    path: `/vault/${id}.txt`,
    content: 'plain code',
    isDirty: false,
    fileType: 'code',
    activity: 'files',
    viewMode: 'edit',
  };
}

/** The shown tab trails activeTabId by a rAF + timeout(0) (skeleton paint). */
async function flushShownTab() {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** Pump n animation frames (the hold loop and the walk's double-rAF both
 *  schedule on rAF — this is how a clobber becomes observable). */
async function pumpFrames(n: number) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
  }
}

/** The ACTIVE pane's scroll container — parked panes are kept mounted with
 *  `data-preview-hidden` on the pane root, so filter by that. */
function activeBody(): HTMLElement {
  const el = Array.from(document.querySelectorAll<HTMLElement>('.prev-body'))
    .find((b) => b.closest('[data-preview-hidden]') === null);
  if (!el) throw new Error('active .prev-body not found');
  return el;
}

beforeEach(() => {
  useEditorStore.setState({
    tabs: [], activeTabId: null, mruOrder: [], viewMode: 'split',
    activePanel: 'files', isFileLoading: false,
  });
  useEditorViewStateStore.setState({ pendingDocLineJump: null, pendingNavRestore: null });
  fakeEditorView.dispatch.mockClear();
  fakeEditorView.focus.mockClear();
});
afterEach(cleanup);

describe('WorkArea doc-line jump vs the activation scroll-hold (StrictMode, real chain)', () => {
  it('A. fresh open under StrictMode: the jump lands and STAYS (no spurious hold(0))', async () => {
    render(createElement(StrictMode, null, createElement(WorkArea)));
    // openFile's commit shape: the tab, its activation AND the slot land in
    // one act (the real handler awaits openFile, then requests the jump —
    // both land before React's scheduler flush → one commit → the slot is
    // pending when the pane's restore effect runs).
    act(() => {
      useEditorStore.setState({ tabs: [mdTab('m1')], activeTabId: 'm1', viewMode: 'preview' });
      useEditorViewStateStore.getState().requestDocLineJump('/vault/m1.md', 5, 0, 4);
    });
    // The pane mounts (StrictMode double-invokes the restore effect —
    // pre-fix the second setup misreads the mount as a reshow → hold(0)).
    await flushShownTab();

    // The real chain: consumer → bridge (claimed by the mounted
    // MarkdownPreview) → walk → scrollIntoView → sentinel scrollTop.
    await waitFor(() => expect(activeBody().scrollTop).toBe(JUMP_SENTINEL_SCROLL), { timeout: 3000 });
    // No hold was armed — the restore effect deferred to the jump.
    expect(activeBody().dataset.restoringScroll).toBeUndefined();

    // The regression guard: pump the hold window's frames — the jump's
    // position must survive them (pre-fix the hold drags it back to 0).
    await pumpFrames(5);
    expect(activeBody().scrollTop).toBe(JUMP_SENTINEL_SCROLL);
    // The slot was consumed by the successful jump.
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
  });

  it('B. parked re-show (prod path too): the jump owns the position, not the parked scroll', async () => {
    // Tab B (markdown, preview) shown and settled; tab A parks it.
    useEditorStore.setState({
      tabs: [mdTab('b'), codeTab('a')], activeTabId: 'b', viewMode: 'preview',
    });
    render(createElement(StrictMode, null, createElement(WorkArea)));
    await flushShownTab();

    // The reader's parked scroll position (B was active here — persist it
    // like a real scroll would, then let the debounced write flush).
    act(() => {
      activeBody().scrollTop = 999;
      fireEvent.scroll(activeBody());
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });

    // Park B behind tab A (code, edit mode — no preview pane of its own).
    act(() => { useEditorStore.getState().setActiveTab('a'); });
    await flushShownTab();
    expect(document.querySelector('.prev-body')?.closest('[data-preview-hidden]')).not.toBeNull();

    // Re-activate B AND request the jump in ONE act — the real
    // openFile-then-request order, landing in one commit.
    act(() => {
      useEditorStore.getState().setActiveTab('b');
      useEditorViewStateStore.getState().requestDocLineJump('/vault/b.md', 5, 0, 4);
    });
    await flushShownTab();

    await waitFor(() => expect(activeBody().scrollTop).toBe(JUMP_SENTINEL_SCROLL), { timeout: 3000 });
    expect(activeBody().dataset.restoringScroll).toBeUndefined();

    // Regression guard: pre-fix the reshow hold re-forces the parked 999.
    await pumpFrames(5);
    expect(activeBody().scrollTop).toBe(JUMP_SENTINEL_SCROLL);
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
  });

  it('C. no pending jump: the reshow hold still applies the kept scroll (guards did not kill it)', async () => {
    useEditorStore.setState({
      tabs: [mdTab('b'), codeTab('a')], activeTabId: 'b', viewMode: 'preview',
    });
    render(createElement(StrictMode, null, createElement(WorkArea)));
    await flushShownTab();

    // Parked reading position, persisted like a real reader scroll.
    act(() => {
      activeBody().scrollTop = 999;
      fireEvent.scroll(activeBody());
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });

    act(() => { useEditorStore.getState().setActiveTab('a'); });
    await flushShownTab();
    // Back to B with NO pending jump: the (tab, active) key changed
    // (false → true), so the reshow logic must run and hold the DOM's
    // kept scroll — this is what the idempotency-key guard must NOT skip.
    act(() => { useEditorStore.getState().setActiveTab('b'); });
    await flushShownTab();

    expect(activeBody().scrollTop).toBe(999);
    expect(activeBody().dataset.restoringScroll).toBe('');
    await pumpFrames(3);
    expect(activeBody().scrollTop).toBe(999);
  });

  it('C2. fresh open without a slot under StrictMode: renders, no crash, no spurious hold', async () => {
    render(createElement(StrictMode, null, createElement(WorkArea)));
    act(() => {
      useEditorStore.setState({ tabs: [mdTab('m2')], activeTabId: 'm2', viewMode: 'preview' });
    });
    await flushShownTab();

    // The real parse pipeline rendered the markdown body.
    await waitFor(() => expect(document.querySelector('.md-preview')).toBeTruthy(), { timeout: 3000 });
    await pumpFrames(3);
    // Fresh mount + no slot: the isMount path returns without any hold —
    // StrictMode's second setup must not arm one (pre-fix it held 0).
    expect(activeBody().dataset.restoringScroll).toBeUndefined();
    expect(document.querySelector('.md-preview')).toBeTruthy();
  });
});

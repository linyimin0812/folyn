// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';
import { WorkArea } from './WorkArea';
import { useEditorStore, type FileTab, type ViewMode } from '@/store/editorStore';
import { useFindUiStore } from '@/store/findUiStore';

// WorkArea's module graph is jsdom-hostile at module-eval (excalidraw runs
// canvas code on import; the registry pulls every file type). The same mock
// set every other work-area/markdown test uses keeps the graph loadable —
// what IS under test is the ⌘F eligibility gate + FindBar wiring, not the
// editor internals.
vi.mock('@/editor/EditorView', () => ({ FolynEditor: () => null }));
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

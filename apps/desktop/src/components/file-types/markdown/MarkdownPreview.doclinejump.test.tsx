// @vitest-environment jsdom
/**
 * MarkdownPreview's doc-line scroller (scrollToSourceLine via
 * docLineNavBridge) — the preview-side landing target of the
 * global-search open-jump (editorViewState.pendingDocLineJump) and the
 * find-bar jump:
 *
 *  - content present: the scroller walks immediately
 *    (navigateToDocLine(root, line, { flash: false })).
 *  - content NOT present yet (the async parse has rendered no
 *    [data-source-line] nodes): the scroller CLAIMS the jump (returns
 *    true — the jump is in the scroller's hands, WorkArea stops retrying)
 *    and HOLDS the line; the walk completes once the parse lands.
 *    Without the hold the walk dead-ended into an empty DOM and the
 *    reader stayed at the top of the file.
 *
 * "Parse not landed" is simulated by mounting with empty content (the
 * exact DOM state the scroller sees before anything has rendered — no
 * [data-source-line] nodes) and then delivering the real content — the
 * same commit shape a parse landing produces (parsedState → re-render).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { createElement } from 'react';

vi.mock('../excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));
// ponytail: mock the registry + ai store so the import graph skips the heavy
// file-type components (excalidraw dist → open-color JSON, markmap →
// window.katex) — these tests only exercise the markdown pipeline.
vi.mock('@/components/file-types/registry', () => ({
  getHandlerByExtension: () => null,
  getHandlerById: () => null,
  getModeComponent: () => null,
}));
vi.mock('@/store/aiConfigStore', () => ({ useAiConfigStore: () => ({}) }));
// The walk's landing call is the assertable boundary here — headingNav's
// own tests cover the DOM walk. Everything else in headingNav stays real
// (previewComponentMap imports snapshotComponentState /
// navigateToHeadingId from the same module).
vi.mock('./headingNav', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./headingNav')>();
  return { ...actual, navigateToDocLine: vi.fn() };
});

import { MarkdownPreview } from './MarkdownPreview';
import { scrollPreviewToDocLine } from './docLineNavBridge';
import { navigateToDocLine, navigateToHeadingLine } from './headingNav';

const navigateToDocLineMock = vi.mocked(navigateToDocLine);

const baseProps = {
  filePath: '/tmp/note.md',
  vaultRoot: '',
  onChange: () => {},
  cursorLine: 0,
  cursorViewportY: 0,
  editorViewportTop: 0,
  hasSelection: false,
};

const DOC = '# one\n\npara two\n\npara three';

const previewRoot = (utils: ReturnType<typeof render>) =>
  utils.container.querySelector('.md-preview') as HTMLElement;

beforeEach(() => {
  navigateToDocLineMock.mockClear();
});
afterEach(cleanup);

describe('MarkdownPreview doc-line scroller (scrollToSourceLine)', () => {
  it('waits for the displayed Markdown to match the outline and honors the last click', () => {
    vi.useFakeTimers();
    const original = Element.prototype.scrollIntoView;
    const landed: string[] = [];
    Element.prototype.scrollIntoView = function () { landed.push(this.textContent ?? ''); };
    try {
      const view = render(createElement(MarkdownPreview, { ...baseProps, content: '# Old\n\n## Stale' }));
      const content = '# New\n\n## Correct\n\n' + 'a'.repeat(6500);
      view.rerender(createElement(MarkdownPreview, { ...baseProps, content }));
      const root = previewRoot(view);
      navigateToHeadingLine(root, 1);
      navigateToHeadingLine(root, 3);
      act(() => { vi.advanceTimersByTime(100); });
      expect(landed).toEqual([]);
      act(() => { vi.advanceTimersByTime(500); });
      act(() => { vi.advanceTimersByTime(100); });
      expect(landed).toEqual(['Correct']);
    } finally {
      Element.prototype.scrollIntoView = original;
      vi.useRealTimers();
    }
  });

  it('claims the bridge and walks immediately when content is rendered', () => {
    const utils = render(createElement(MarkdownPreview, { ...baseProps, content: DOC }));
    const root = previewRoot(utils);
    // The bridge claim effect ran on mount (RTL render flushes effects).
    expect(root.querySelectorAll('[data-source-line]').length).toBeGreaterThan(0);

    expect(scrollPreviewToDocLine(5)).toBe(true);
    expect(navigateToDocLineMock).toHaveBeenCalledTimes(1);
    expect(navigateToDocLineMock).toHaveBeenCalledWith(root, 5, { flash: false });
  });

  it('holds the line while nothing is rendered, then walks when the parse lands', () => {
    // Empty mount: no [data-source-line] in the DOM — the state the
    // scroller sees when the parse has not landed yet.
    const utils = render(createElement(MarkdownPreview, { ...baseProps, content: '' }));
    const root = previewRoot(utils);
    expect(root.querySelector('[data-source-line]')).toBeNull();

    // The scroller CLAIMS the jump (true) even with nothing rendered —
    // it owns the parse timing, so WorkArea's retry loop can stop.
    expect(scrollPreviewToDocLine(5)).toBe(true);
    expect(navigateToDocLineMock).not.toHaveBeenCalled();

    // The parse lands (small doc → synchronous setParsedContent in the
    // parse effect; the walk layout effect re-runs on the pipeline-state
    // deps and completes the held jump).
    utils.rerender(createElement(MarkdownPreview, { ...baseProps, content: DOC }));
    expect(navigateToDocLineMock).toHaveBeenCalledTimes(1);
    expect(navigateToDocLineMock).toHaveBeenCalledWith(root, 5, { flash: false });
  });

  it('a later jump replaces a held line (latest wins) and both walk once content exists', () => {
    const utils = render(createElement(MarkdownPreview, { ...baseProps, content: '' }));

    expect(scrollPreviewToDocLine(3)).toBe(true);
    expect(scrollPreviewToDocLine(7)).toBe(true);
    expect(navigateToDocLineMock).not.toHaveBeenCalled();

    utils.rerender(createElement(MarkdownPreview, { ...baseProps, content: DOC }));
    // Only the LATEST held line walks.
    expect(navigateToDocLineMock).toHaveBeenCalledTimes(1);
    expect(navigateToDocLineMock).toHaveBeenCalledWith(previewRoot(utils), 7, { flash: false });
  });
});

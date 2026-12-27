// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('../excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));
vi.mock('@/components/file-types/registry', () => ({
  getHandlerByExtension: () => null,
  getHandlerById: () => null,
  getModeComponent: () => null,
}));
vi.mock('@/store/aiConfigStore', () => ({ useAiConfigStore: () => ({}) }));

import { MarkdownPreview } from './MarkdownPreview';
import { useCommentStore } from '@/store/commentStore';

afterEach(() => {
  cleanup();
  useCommentStore.setState({ threadsByPath: {}, loadedPaths: {} });
  useCommentStore.getState().resetForVault();
  window.getSelection()?.removeAllRanges();
});

describe('MarkdownPreview comment selection', () => {
  it('shows a comment draft after releasing a text selection', async () => {
    const { container } = render(
      <MarkdownPreview
        content={'正文保留 7 天。'}
        filePath="note.md"
        vaultRoot="/tmp/vault"
      />,
    );
    const root = container.querySelector('.md-preview') as HTMLElement;
    expect(root.querySelector('[data-folyn-comments-ui]')).not.toBeNull();
    const textNode = Array.from(root.querySelectorAll('p')).map((p) => p.firstChild).find((n) => n) as Text;
    expect(textNode.textContent).toContain('7 天');
    const start = textNode.textContent!.indexOf('7 天');
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + 3);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 10, top: 20, right: 40, bottom: 32, width: 30, height: 12 }),
    });
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [{ left: 10, top: 20, right: 40, bottom: 32, width: 30, height: 12 }],
    });
    // Release in the preview padding (outside .md-preview) — the document
    // listener must still capture the live selection.
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const draft = useCommentStore.getState().draft;
    expect(draft?.anchor.quote).toBe('7 天');
    expect(draft?.docPath).toBe('note.md');
  });

  it('offers comments for an externally opened file without a vault', async () => {
    const { container } = render(
      <MarkdownPreview
        content={'外部正文保留 7 天。'}
        filePath="/Users/alice/docs/external.md"
        vaultRoot=""
      />,
    );
    const root = container.querySelector('.md-preview') as HTMLElement;
    expect(root.querySelector('[data-folyn-comments-ui]')).not.toBeNull();
  });
});

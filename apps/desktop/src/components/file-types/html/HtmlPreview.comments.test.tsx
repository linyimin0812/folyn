// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCommentStore } from '@/store/commentStore';
import { CommentFloatingUi } from '@/components/comments/CommentFloatingUi';
import { CommentPanel } from '@/components/comments/CommentPanel';
import { PreviewActionsContext } from '@/components/work-area/PreviewActionsContext';
import { TabBar } from '@/components/work-area/TabBar';
import { PreviewActiveContext } from '../markdown/PreviewActiveContext';
import { HtmlPreview } from './HtmlPreview';

vi.mock('../web/WebViewer', () => ({ hideWebviewsForOverlay: vi.fn() }));

afterEach(() => {
  cleanup();
  useCommentStore.setState({ threadsByPath: {}, loadedPaths: {} });
  useCommentStore.getState().resetForVault();
  vi.restoreAllMocks();
});

function setup(panelOpen = false, content = '<p>正文</p>') {
  useCommentStore.setState({ panelOpen, loadedPaths: { 'page.html': true } });
  const { container } = render(<>
    <HtmlPreview filePath="page.html" vaultRoot="/vault" content={content} />
    <CommentFloatingUi />
    {panelOpen && <CommentPanel docPath="page.html" />}
  </>);
  const iframe = container.querySelector('iframe')!;
  const channel = iframe.srcdoc.match(/var CHANNEL = "([^"]+)"/)![1];
  const outgoing = vi.spyOn(iframe.contentWindow!, 'postMessage');
  const send = (type: string, fields = {}) => {
    fireEvent(window, new MessageEvent('message', {
      source: iframe.contentWindow,
      data: { source: 'folyn-html-preview', channel, type, ...fields },
    }));
  };
  send('ready');
  send('text', { text: '正文' });
  const pick = screen.getByRole('button', { name: '圈选评论' });
  const block = () => send('block', { start: 0, end: 2, x: 135, y: 57 });
  return { pick, send, outgoing, block, iframe };
}

function PreviewHost({ focus = false, active = true }: { focus?: boolean; active?: boolean }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <>
      {!focus && (
        <TabBar
          previewActionsRef={setTarget}
          tabs={[{ id: 'a', path: 'page.html', name: 'page.html', content: '', fileType: 'html', isDirty: false, activity: 'files' }]}
          activeTabId="a" mruOrder={['a']}
          onSelectTab={vi.fn()} onCloseTab={vi.fn()} onCloseOthers={vi.fn()} onTogglePin={vi.fn()}
        />
      )}
      <PreviewActionsContext.Provider value={target}>
        <PreviewActiveContext.Provider value={active}>
          <div className="prev-body">
            <HtmlPreview filePath="page.html" vaultRoot="/vault"
              content='<main style="position:fixed;inset:0;z-index:99999">正文</main>' />
          </div>
        </PreviewActiveContext.Provider>
      </PreviewActionsContext.Provider>
    </>
  );
}

describe('HTML block comment mode', () => {
  it('offers block comments for an externally opened file without a vault', () => {
    render(
      <HtmlPreview filePath="/Users/alice/docs/external.html" vaultRoot="" content="<p>正文</p>" />,
    );
    expect(screen.getByRole('button', { name: '圈选评论' })).toBeTruthy();
  });

  it('keeps the icons outside the scrolling tabs and floats them only in focus mode', () => {
    useCommentStore.setState({ loadedPaths: { 'page.html': true } });
    const { container, rerender } = render(<PreviewHost />);
    const frame = container.querySelector('iframe')!;
    const scrollArea = container.querySelector('[data-tab-id]')!.parentElement!;
    const actions = screen.getByRole('group', { name: '评论' });
    expect(scrollArea.contains(actions)).toBe(false);
    expect(scrollArea.parentElement!.contains(actions)).toBe(true);
    expect(frame.parentElement!.childElementCount).toBe(1);
    expect(actions.contains(screen.getByRole('button', { name: '圈选评论' }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '打开评论面板' }));
    expect(useCommentStore.getState().panelOpen).toBe(true);
    expect(screen.getByRole('group', { name: '评论' })).toBe(actions);
    fireEvent.click(screen.getByRole('button', { name: '关闭评论面板' }));
    expect(useCommentStore.getState().panelOpen).toBe(false);

    // jsdom exposes the frame document. Only the test uses it to detect a reload.
    const doc = frame.contentDocument!;
    doc.documentElement.scrollTop = 320;
    rerender(<PreviewHost focus />);
    const floating = screen.getByRole('group', { name: '评论' });
    expect(floating.parentElement).toBe(frame.parentElement);
    expect(Array.from(floating.classList)).toEqual(expect.arrayContaining(['absolute', 'right-2', 'top-2']));
    rerender(<PreviewHost />);
    expect(frame.parentElement!.childElementCount).toBe(1);
    expect(screen.getByRole('button', { name: '圈选评论' })).toBeTruthy();
    expect(frame.contentDocument).toBe(doc);
    expect(doc.documentElement.scrollTop).toBe(320);
    rerender(<PreviewHost active={false} />);
    expect(screen.queryByRole('group', { name: '评论' })).toBeNull();
    expect(container.querySelector('iframe')).toBe(frame);
  });

  it('only opens the composer for an explicitly picked block, at the frame-relative point', () => {
    const { pick, send, outgoing, block, iframe } = setup();
    const srcDoc = iframe.srcdoc;
    vi.spyOn(iframe, 'getBoundingClientRect').mockReturnValue(new DOMRect(240, 90, 800, 600));
    send('selection', { selection: { start: 0, end: 2 } });
    block();
    expect(useCommentStore.getState().draft).toBeNull();
    fireEvent.click(pick);
    expect(outgoing).toHaveBeenCalledWith(expect.objectContaining({ type: 'pick-mode', enabled: true }), '*');
    expect(pick.getAttribute('aria-pressed')).toBe('true');
    send('empty-block');
    expect(screen.getByRole('status').textContent).toContain('没有文字');
    block();
    expect(pick.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    expect(useCommentStore.getState().draft).toMatchObject({
      docPath: 'page.html', anchor: { quote: '正文' }, rect: { left: 375, top: 147 },
    });
    expect(iframe.srcdoc).toBe(srcDoc);
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('supports escape from either side of the iframe and uses the open side panel', () => {
    const { pick, send, block } = setup(true);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(pick);
    expect(screen.getByRole('status').parentElement!.classList.contains('bottom-3')).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(pick.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pick);
    send('cancel-pick');
    expect(useCommentStore.getState().draft).toBeNull();
    expect(pick.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pick);
    block();
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    expect(useCommentStore.getState().card).toBeNull();
  });

  it('keeps explicit confirmation when picking a new location for a comment', () => {
    const { pick, block } = setup(true);
    act(() => useCommentStore.getState().startRelink('thread'));
    fireEvent.click(pick);
    block();
    expect(screen.getByRole('button', { name: '关联到此评论' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

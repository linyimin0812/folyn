// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CommentFloatingUi } from '@/components/comments/CommentFloatingUi';
import { useCommentStore } from '@/store/commentStore';
import { MarkdownPreview } from './MarkdownPreview';
import { PreviewActiveContext } from './PreviewActiveContext';

vi.mock('../excalidraw/ExcalidrawPreview', () => ({ ExcalidrawPreview: () => null }));
vi.mock('@/components/file-types/registry', () => ({
  getHandlerByExtension: () => null,
  getHandlerById: () => null,
  getModeComponent: () => null,
}));
vi.mock('@/store/aiConfigStore', () => ({ useAiConfigStore: () => ({}) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useCommentStore.getState().resetForVault();
  window.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
});

function preview(active: boolean) {
  return <>
    <PreviewActiveContext.Provider value={active}>
      <MarkdownPreview content="正文保留 7 天。" filePath="note.md" vaultRoot="/tmp/vault" />
    </PreviewActiveContext.Provider>
    <CommentFloatingUi />
  </>;
}

function selectPhrase(top = 200) {
  const { container, rerender } = render(preview(true));
  const paragraph = container.querySelector('.md-preview p')!;
  const text = paragraph.firstChild!;
  const rect = new DOMRect(30, top, 45, 18);
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => rect });
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect] });
  fireEvent.mouseDown(paragraph, { button: 0 });
  const range = document.createRange();
  const start = text.textContent!.indexOf('7 天');
  range.setStart(text, start);
  range.setEnd(text, start + 3);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent(document, new Event('selectionchange'));
  return { paragraph, rerender };
}

describe('Markdown selection comment toolbar', () => {
  it('opens a comment from the visible toolbar after a drag', async () => {
    const { paragraph } = selectPhrase();
    fireEvent.mouseUp(paragraph, { clientX: 465, clientY: 304 });
    const button = await screen.findByRole('button', { name: '评论' });
    expect(button.parentElement!.style.left).toBe('465px');
    expect(button.parentElement!.style.top).toBe('292px');
    fireEvent.mouseUp(button);
    fireEvent.click(button);
    fireEvent(document, new Event('selectionchange'));
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    expect(screen.getByText('7 天')).toBeTruthy();
  });

  it('handles a release intercepted by a child before it bubbles to document', async () => {
    const { paragraph } = selectPhrase();
    paragraph.addEventListener('mouseup', (event) => event.stopPropagation());
    fireEvent.mouseUp(paragraph);
    expect(await screen.findByRole('button', { name: '评论' })).toBeTruthy();
  });

  it('waits for release, then catches a selection finalized after mouseup', async () => {
    const { paragraph } = selectPhrase();
    const selection = window.getSelection()!;
    const range = selection.getRangeAt(0).cloneRange();
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(screen.queryByRole('button', { name: '评论' })).toBeNull();
    selection.removeAllRanges();
    fireEvent.mouseUp(paragraph, { clientX: 349, clientY: 140 });
    await act(async () => { await new Promise(requestAnimationFrame); });
    selection.addRange(range);
    fireEvent(document, new Event('selectionchange'));
    const button = await screen.findByRole('button', { name: '评论' });
    expect(button.parentElement!.style.left).toBe('349px');
  });

  it('places the action below the pointer near the top right edge', async () => {
    const { paragraph } = selectPhrase();
    fireEvent.mouseUp(paragraph, { clientX: window.innerWidth - 2, clientY: 9 });
    const button = await screen.findByRole('button', { name: '评论' });
    const { left, top } = button.parentElement!.style;
    expect(parseFloat(left)).toBeLessThanOrEqual(window.innerWidth - 40);
    expect(parseFloat(top)).toBeGreaterThan(9);
  });

  it('keeps the toolbar visible when selecting the last visible line', async () => {
    const { paragraph } = selectPhrase(window.innerHeight - 19);
    fireEvent.mouseUp(paragraph, { clientX: 150, clientY: window.innerHeight - 1 });
    const button = await screen.findByRole('button', { name: '评论' });
    expect(parseFloat(button.parentElement!.style.top)).toBeLessThan(window.innerHeight - 1);
  });

  it('cancels a queued selection when the preview is parked', async () => {
    const { paragraph, rerender } = selectPhrase();
    fireEvent.mouseUp(paragraph);
    rerender(preview(false));
    fireEvent(document, new Event('selectionchange'));
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(screen.queryByRole('button', { name: '评论' })).toBeNull();
    expect(useCommentStore.getState().draft).toBeNull();
  });
});

describe('table comment selection', () => {
  function mockHighlights() {
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal('CSS', { highlights });
    vi.stubGlobal('Highlight', class extends Set<Range> {
      constructor(...ranges: Range[]) { super(ranges); }
    });
    return highlights;
  }

  it.each([true, false])('paints a live row selection before release (comments enabled: %s)', async (enabled) => {
    const highlights = mockHighlights();
    const { container } = render(<>
      <MarkdownPreview
        content={'| # | 决策 | 结论 |\n|---|---|---|\n|1|调用方式|子 Agent 包装成工具，模型自主调用|'}
        filePath="table.md" vaultRoot={enabled ? '/vault' : ''}
      />
      <CommentFloatingUi />
    </>);
    await act(async () => { await new Promise(requestAnimationFrame); });
    const cells = container.querySelectorAll<HTMLTableCellElement>('tbody td');
    const selection = window.getSelection()!;
    const selectedText = (key: string) => Array.from(highlights.get(key)!, range => range.toString());
    fireEvent.mouseDown(cells[0], { button: 0 });
    selection.setBaseAndExtent(cells[0].firstChild!, 0, cells[2].firstChild!, '子 Agent 包装成工具，模'.length);
    fireEvent(document, new Event('selectionchange'));
    expect(container.querySelector('table[data-table-selection]')).not.toBeNull();
    expect(container.querySelector('td[data-table-selection]')).toBeNull();
    expect(selectedText('folyn-table-selection')).toEqual(['1调用方式子 Agent 包装成工具，模']);
    expect(useCommentStore.getState().draft).toBeNull();
    expect(screen.queryByRole('button', { name: '评论' })).toBeNull();

    selection.extend(cells[1].firstChild!, 2);
    fireEvent(document, new Event('selectionchange'));
    expect(selectedText('folyn-table-selection')).toEqual(['1调用']);
    fireEvent.mouseUp(cells[1], { clientX: 178, clientY: 108 });
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(selectedText(enabled ? 'folyn-comment-draft' : 'folyn-table-selection')).toEqual(['1调用']);
    expect(highlights.has('folyn-table-selection')).toBe(!enabled);
    expect(highlights.has('folyn-comment-draft')).toBe(enabled);
    expect(!!screen.queryByRole('button', { name: '评论' })).toBe(enabled);
    fireEvent.mouseDown(cells[2], { button: 0 });
    selection.removeAllRanges();
    fireEvent(document, new Event('selectionchange'));
    expect(container.querySelector('[data-table-selection]')).toBeNull();
    expect(highlights.has('folyn-table-selection')).toBe(false);
  });

  it('paints a backwards selection in the table focus view and clears it on Escape', () => {
    const highlights = mockHighlights();
    const { container } = render(
      <MarkdownPreview content={'|规则|说明|\n|---|---|\n|不越权|只读授权数据|'}
        filePath="table.md" vaultRoot="/vault" />
    );
    fireEvent.click(container.querySelector('[aria-label="专注查看表格"]')!);
    const cells = document.querySelectorAll<HTMLTableCellElement>('.md-focus-table-body tbody td');
    window.getSelection()!.setBaseAndExtent(cells[1].firstChild!, 2, cells[0].firstChild!, 0);
    fireEvent(document, new Event('selectionchange'));
    expect(cells[0].closest('table')!.hasAttribute('data-table-selection')).toBe(true);
    expect(Array.from(highlights.get('folyn-table-selection')!, r => r.toString())).toEqual(['不越权只读']);
    expect(container.querySelector('[data-table-selection]')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(highlights.has('folyn-table-selection')).toBe(false);
    expect(useCommentStore.getState().draft).toBeNull();
  });

  it('keeps native selection visible when the Highlight API is unavailable', async () => {
    vi.stubGlobal('Highlight', undefined);
    const { container } = render(<>
      <MarkdownPreview content={'|规则|说明|\n|---|---|\n|不越权|只读授权数据|'}
        filePath="table.md" vaultRoot="/vault" />
      <CommentFloatingUi />
    </>);
    await act(async () => { await new Promise(requestAnimationFrame); });
    const cells = container.querySelectorAll('tbody td');
    fireEvent.mouseDown(cells[0], { button: 0 });
    window.getSelection()!.setBaseAndExtent(cells[0].firstChild!, 0, cells[1].firstChild!, 2);
    fireEvent.mouseUp(cells[1], { clientX: 345, clientY: 120 });
    await screen.findByRole('button', { name: '评论' });
    expect(container.querySelector('[data-table-selection]')).toBeNull();
    expect(useCommentStore.getState().draft?.anchor.quote).toBe('不越权\t只读');
  });

  it('highlights the selected text across rows, including inline formatting', async () => {
    const highlights = mockHighlights();
    const { container } = render(<>
      <MarkdownPreview content={'|规则|说明|\n|---|---|\n|不越权|只读授权数据|\n|可恢复|**进程重启**、副本切换、平台重投都不会重复执行|'}
        filePath="table.md" vaultRoot="/vault" />
      <CommentFloatingUi />
    </>);
    await act(async () => { await new Promise(requestAnimationFrame); });
    const cells = container.querySelectorAll<HTMLTableCellElement>('tbody td');
    const end = cells[3].lastChild!;
    const stop = '、副本切换、平台重投都'.length;
    fireEvent.mouseDown(cells[0], { button: 0 });
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(cells[0].firstChild!, 0, end, stop);
    fireEvent.mouseUp(cells[3], { clientX: 355, clientY: 90 });
    await screen.findByRole('button', { name: '评论' });
    const ranges = Array.from(highlights.get('folyn-comment-draft')!);
    expect(ranges).toHaveLength(1);
    expect(ranges[0].startContainer).toBe(cells[0].firstChild);
    expect(ranges[0].endContainer).toBe(end);
    expect(ranges[0].toString()).toBe('不越权只读授权数据可恢复进程重启、副本切换、平台重投都');
    expect(selection.focusNode).toBe(end);
    expect(selection.focusOffset).toBe(stop);
    fireEvent.mouseDown(cells[0], { button: 0 });
    expect(highlights.has('folyn-comment-draft')).toBe(false);
    expect(container.querySelector('[data-table-selection]')).toBeNull();
  });

  it('highlights only text across a whole row and preserves empty columns in the quote', async () => {
    const highlights = mockHighlights();
    const { container } = render(<>
      <MarkdownPreview content={'|编号|分类|负责人|工期|\n|---|---|---|---|\n|D|**项目**与权限||3 天|\n|E|工程|A|4 天|'}
        filePath="table.md" vaultRoot="/vault" />
      <CommentFloatingUi />
    </>);
    await act(async () => { await new Promise(requestAnimationFrame); });
    const cells = container.querySelectorAll<HTMLTableCellElement>('tbody td');
    const selection = window.getSelection()!;
    fireEvent.mouseDown(cells[3], { button: 0 });
    selection.setBaseAndExtent(cells[3].firstChild!, 3, cells[0].firstChild!, 0);
    fireEvent.mouseUp(cells[0], { clientX: 272, clientY: 280 });
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(selection.toString()).toBe('D项目与权限3 天');
    const button = await screen.findByRole('button', { name: '评论' });
    expect(button.parentElement!.style.left).toBe('272px');
    expect(container.querySelector('td[data-table-selection]')).toBeNull();
    expect(Array.from(highlights.get('folyn-comment-draft')!, r => r.toString())).toEqual(['D项目与权限3 天']);
    expect(selection.anchorNode).toBe(cells[3].firstChild);
    expect(selection.focusNode).toBe(cells[0].firstChild);
    expect(useCommentStore.getState().draft?.anchor.quote).toBe('D\t项目与权限\t\t3 天');

    fireEvent.mouseDown(cells[3], { button: 0 });
    expect(container.querySelector('[data-table-selection]')).toBeNull();
    selection.setBaseAndExtent(cells[3].firstChild!, 2, cells[5].firstChild!, 1);
    fireEvent.mouseUp(cells[5], { clientX: 522, clientY: 302 });
    await screen.findByRole('button', { name: '评论' });
    expect(useCommentStore.getState().draft?.anchor.quote).toBe('天\nE\t工');
    const ranges = Array.from(highlights.get('folyn-comment-draft')!);
    expect(ranges.map((range) => range.toString())).toEqual(['天E工']);
    expect(ranges[0].startContainer).toBe(cells[3].firstChild);
    expect(ranges[0].endContainer).toBe(cells[5].firstChild);
  });
});

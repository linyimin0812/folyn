// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { buildTextAnchor, createCommentThread } from '@/comments/anchor';
import { useCommentStore } from '@/store/commentStore';
import { CommentFloatingUi } from './CommentFloatingUi';
import { CommentPanel } from './CommentPanel';

vi.mock('@/comments/commentStorage', () => ({
  saveCommentThreads: vi.fn(async () => {}),
  loadCommentThreads: vi.fn(async () => []),
}));

const docPath = 'note.md';
const anchor = buildTextAnchor('报价 200 元', 3, 8);
const rect = { left: 1000, right: 1000, top: 730, bottom: 730 };

afterEach(() => {
  cleanup();
  useCommentStore.getState().resetForVault();
  vi.restoreAllMocks();
});

describe('preview comment surfaces', () => {
  it('keeps a new comment on screen after resize and posts with the chosen status', async () => {
    const store = useCommentStore.getState();
    store.setDraft({ docPath, anchor, rect });
    store.openCardNew();
    render(<CommentFloatingUi />);
    const card = screen.getByRole('dialog');
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 352, 250));
    fireEvent(window, new Event('resize'));
    expect(parseFloat(card.style.top) + 250).toBeLessThan(rect.top);
    expect(parseFloat(card.style.left) + 352).toBeLessThan(window.innerWidth);
    const submit = screen.getByRole('button', { name: '提交' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '含税吗？' } });
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => { fireEvent.click(submit); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useCommentStore.getState().threadsByPath[docPath][0].status).toBe('pending');
  });

  it('shares modified quotes and replies across the popover and panel, and filters by status', () => {
    const thread = createCommentThread({ id: 'quote', documentPath: docPath, anchor, status: 'normal' });
    thread.locateState = 'modified';
    thread.located = { start: 3, end: 8, text: '250 元' };
    thread.replies = [{ id: 'first', author: 'user', text: '含税吗？', createdAt: thread.createdAt }];
    useCommentStore.setState({ loadedPaths: { [docPath]: true }, threadsByPath: { [docPath]: [thread] } });
    useCommentStore.getState().openCardThread(thread.id, rect);
    const { rerender } = render(<CommentFloatingUi />);
    expect(screen.getByText('200 元').tagName).toBe('DEL');
    expect(screen.getByText('250 元')).toBeTruthy();
    const input = screen.getByRole('textbox', { name: '回复' });
    fireEvent.change(input, { target: { value: '已确认含税' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(screen.queryByText('已确认含税')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'resolved' } });
    act(() => {
      useCommentStore.getState().setPanelOpen(true);
      useCommentStore.getState().selectThread(null);
    });
    rerender(<CommentPanel docPath={docPath} />);
    expect(screen.getByText('已确认含税')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(screen.queryByText('已确认含税')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '待处理' }));
    expect(screen.queryByText('250 元')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '已解决' }));
    expect(screen.getByText('250 元')).toBeTruthy();
  });
});

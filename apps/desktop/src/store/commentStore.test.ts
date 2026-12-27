import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTextAnchor } from '@/comments/anchor';

const { loadCommentThreads, saveCommentThreads, askCommentAi, requestCommentEdits } = vi.hoisted(() => ({
  loadCommentThreads: vi.fn(),
  saveCommentThreads: vi.fn(async () => {}),
  askCommentAi: vi.fn(),
  requestCommentEdits: vi.fn(),
}));

vi.mock('@/comments/commentStorage', () => ({
  loadCommentThreads,
  saveCommentThreads,
  deleteDocumentComments: vi.fn(),
}));
vi.mock('@/comments/commentAi', () => ({
  askCommentAi,
  requestCommentEdits,
}));

import { useCommentStore } from './commentStore';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('commentStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadCommentThreads.mockResolvedValue([]);
    saveCommentThreads.mockResolvedValue(undefined);
    // resetForVault preserves external documents (their tabs survive a vault
    // switch); tests still need a clean slate for every document.
    useCommentStore.setState({ threadsByPath: {}, loadedPaths: {} });
    useCommentStore.getState().resetForVault();
  });

  it('creates a thread with the main comment, clears the card/draft, and keeps the panel state', async () => {
    const store = useCommentStore.getState();
    const doc = '说明：保留 7 天。';
    const anchor = buildTextAnchor(doc, doc.indexOf('7 天'), doc.indexOf('7 天') + 3);
    store.setPanelOpen(false);
    store.setDraft({ docPath: 'note.md', anchor, rect: { left: 0, top: 0, right: 1, bottom: 1 } });
    store.openCardNew();
    const id = await useCommentStore.getState().createThread({
      docPath: 'note.md',
      anchor,
      text: '改成 30 天',
      status: 'pending',
    });
    expect(id).toBeTruthy();
    const state = useCommentStore.getState();
    const thread = state.threadsByPath['note.md']?.[0];
    expect(thread?.status).toBe('pending');
    expect(thread?.replies).toHaveLength(1);
    expect(thread?.replies[0].text).toBe('改成 30 天');
    expect(state.selectedThreadId).toBe(thread?.id);
    expect(state.draft).toBeNull();
    expect(state.card).toBeNull();
    expect(state.panelOpen).toBe(false);
    await flush();
    expect(saveCommentThreads).toHaveBeenCalledWith('note.md', expect.any(Array));
  });

  it('appends replies without changing the pending count, and updates status', async () => {
    const st = useCommentStore.getState();
    const doc = '甲乙丙丁';
    const anchor = buildTextAnchor(doc, 0, 2);
    const id = await st.createThread({ docPath: 'note.md', anchor, text: '主评论', status: 'pending' });
    await useCommentStore.getState().addReply(id!, '第一条回复');
    await useCommentStore.getState().addReply(id!, '第二条回复');
    let thread = useCommentStore.getState().threadsByPath['note.md']?.[0];
    expect(thread?.replies.map((r) => r.text)).toEqual(['主评论', '第一条回复', '第二条回复']);
    expect(thread?.status).toBe('pending');
    await useCommentStore.getState().setThreadStatus(id!, 'resolved');
    thread = useCommentStore.getState().threadsByPath['note.md']?.[0];
    expect(thread?.status).toBe('resolved');
    expect(thread?.replies).toHaveLength(3);
  });

  it('relocates, unanchors, and manually relinks while preserving discussion and status', async () => {
    const st = useCommentStore.getState();
    const original = '说明：保留 7 天。另外超过 7 天自动清理。';
    const anchor = buildTextAnchor(original, original.indexOf('保留 7 天') + 3, original.indexOf('保留 7 天') + 6);
    const id = await st.createThread({ docPath: 'note.md', anchor, text: '主评论', status: 'pending' });
    await useCommentStore.getState().addReply(id!, '回复');
    useCommentStore.getState().relocateDocument('note.md', '说明：保留 30 天。另外超过 7 天自动清理。');
    let thread = useCommentStore.getState().threadsByPath['note.md']?.[0];
    expect(thread?.locateState).toBe('modified');
    expect(thread?.located?.text).toBe('30 天');
    expect(thread?.originalQuote).toBe('7 天');
    expect(thread?.replies).toHaveLength(2);
    expect(thread?.status).toBe('pending');

    useCommentStore.getState().relocateDocument('note.md', '说明：。另外超过 7 天自动清理。');
    thread = useCommentStore.getState().threadsByPath['note.md']?.[0];
    expect(thread?.locateState).toBe('unanchored');
    expect(thread?.status).toBe('pending');

    const selectable = '说明：保留 30 天。另外超过 7 天自动清理。';
    const newAnchor = buildTextAnchor(selectable, selectable.indexOf('自动清理'), selectable.indexOf('自动清理') + 4);
    await useCommentStore.getState().relinkThread(id!, newAnchor);
    thread = useCommentStore.getState().threadsByPath['note.md']?.[0];
    expect(thread?.manual).toBe(true);
    expect(thread?.locateState).toBe('modified');
    expect(thread?.located?.text).toBe('自动清理');
    expect(thread?.replies).toHaveLength(2);
  });

  it('asks AI and stores an AI-authored reply without changing the document', async () => {
    const st = useCommentStore.getState();
    const anchor = buildTextAnchor('保留 7 天', 3, 6);
    const id = await st.createThread({ docPath: 'note.md', anchor, text: '这里为什么要 7 天？' });
    askCommentAi.mockResolvedValue('根据说明，这是试用期。');
    await useCommentStore.getState().askAi(id!, '请结合上下文解释');
    const thread = useCommentStore.getState().threadsByPath['note.md']?.[0];
    expect(thread?.replies.at(-1)?.author).toBe('ai');
    expect(thread?.replies.at(-1)?.text).toBe('根据说明，这是试用期。');
    expect(thread?.status).toBe('normal');
  });

  it('records AI failures on the thread without adding a reply', async () => {
    const st = useCommentStore.getState();
    const anchor = buildTextAnchor('保留 7 天', 3, 6);
    const id = await st.createThread({ docPath: 'note.md', anchor, text: '评论' });
    askCommentAi.mockRejectedValue(new Error('未配置模型'));
    await useCommentStore.getState().askAi(id!, '提问');
    const state = useCommentStore.getState();
    expect(state.aiErrorByThread[id!]).toBe('未配置模型');
    expect(state.threadsByPath['note.md']?.[0].replies).toHaveLength(1);
  });

  it('deletes a thread and clears selection/card state', async () => {
    const st = useCommentStore.getState();
    const anchor = buildTextAnchor('保留 7 天', 3, 6);
    const id = await st.createThread({ docPath: 'note.md', anchor, text: '评论' });
    useCommentStore.getState().openCardThread(id!, { left: 0, top: 0, right: 1, bottom: 1 });
    await useCommentStore.getState().deleteThread(id!);
    const state = useCommentStore.getState();
    expect(state.threadsByPath['note.md']).toHaveLength(0);
    expect(state.selectedThreadId).toBeNull();
    expect(state.card).toBeNull();
  });

  it('keeps external document comments across a vault switch', async () => {
    const externalDoc = '/Users/alice/docs/design.md';
    const anchor = buildTextAnchor('保留 7 天', 3, 6);
    const id = await useCommentStore.getState().createThread({
      docPath: externalDoc,
      anchor,
      text: '外部文档评论',
      status: 'pending',
    });
    expect(id).toBeTruthy();
    await useCommentStore.getState().createThread({
      docPath: 'note.md',
      anchor,
      text: '库内文档评论',
    });

    useCommentStore.getState().resetForVault();
    const state = useCommentStore.getState();
    expect(state.threadsByPath[externalDoc]).toHaveLength(1);
    expect(state.threadsByPath[externalDoc]?.[0].replies[0].text).toBe('外部文档评论');
    expect(state.loadedPaths[externalDoc]).toBe(true);
    expect(state.threadsByPath['note.md']).toBeUndefined();
    expect(state.loadedPaths['note.md']).toBeUndefined();

    // The external document's pending save is still allowed to land.
    await flush();
    expect(saveCommentThreads).toHaveBeenCalledWith(externalDoc, expect.any(Array));
  });

  it('applies an external document load that finishes after a vault switch', async () => {
    const externalDoc = '/Users/alice/docs/slow.md';
    let resolveLoad: (threads: unknown[]) => void = () => {};
    loadCommentThreads.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    );
    const loading = useCommentStore.getState().ensureLoaded(externalDoc);
    useCommentStore.getState().resetForVault();
    const anchor = buildTextAnchor('保留 7 天', 3, 6);
    resolveLoad([
      {
        id: 'loaded',
        documentPath: externalDoc,
        originalQuote: '7 天',
        sourceAnchor: anchor,
        anchor,
        manual: false,
        located: { start: 3, end: 6, text: '7 天' },
        locateState: 'anchored',
        status: 'normal',
        replies: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    await loading;
    expect(useCommentStore.getState().threadsByPath[externalDoc]).toHaveLength(1);
    expect(useCommentStore.getState().loadedPaths[externalDoc]).toBe(true);
  });
});

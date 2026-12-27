import { beforeEach, describe, expect, it } from 'vitest';
import { __internals as fsMock } from '@tauri-apps/plugin-fs';
import { buildTextAnchor, createCommentThread } from './anchor';
import {
  deleteDocumentComments,
  loadCommentThreads,
  saveCommentThreads,
} from './commentStorage';

function makeThread(docPath: string) {
  const docText = '说明：保留 7 天。';
  const start = docText.indexOf('7 天');
  const anchor = buildTextAnchor(docText, start, start + 3);
  return createCommentThread({
    id: 't1',
    documentPath: docPath,
    anchor,
    status: 'pending',
    now: 1000,
  });
}

describe('external document comments', () => {
  beforeEach(() => {
    fsMock.reset();
  });

  it('round-trips comments under the app data directory without touching the document', async () => {
    const docPath = '/Users/alice/docs/design.md';
    const thread = makeThread(docPath);
    await saveCommentThreads(docPath, [thread]);

    const loaded = await loadCommentThreads(docPath);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe('t1');
    expect(loaded[0].documentPath).toBe(docPath);
    expect(loaded[0].originalQuote).toBe('7 天');
    expect(loaded[0].status).toBe('pending');

    // The external document itself is never a comment-storage path.
    expect(fsMock.root.children.has('Users')).toBe(false);
  });

  it('keys the same file opened via a home-relative path to one comment file', async () => {
    const absolute = '/mock/home/docs/design.md';
    await saveCommentThreads(absolute, [makeThread(absolute)]);

    const loaded = await loadCommentThreads('~/docs/design.md');
    expect(loaded).toHaveLength(1);
    expect(loaded[0].documentPath).toBe('~/docs/design.md');
  });

  it('removes the comment file when the last thread is deleted', async () => {
    const docPath = '/Users/alice/docs/design.md';
    await saveCommentThreads(docPath, [makeThread(docPath)]);
    await saveCommentThreads(docPath, []);
    expect(await loadCommentThreads(docPath)).toEqual([]);

    await saveCommentThreads(docPath, [makeThread(docPath)]);
    await deleteDocumentComments(docPath);
    expect(await loadCommentThreads(docPath)).toEqual([]);
  });
});

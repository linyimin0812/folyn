import { describe, expect, it } from 'vitest';
import { buildTextAnchor, createCommentThread } from './anchor';
import { applyReviewEdits, buildReview } from './review';

function makeThread(id: string, quote: string, doc: string) {
  const start = doc.indexOf(quote);
  return createCommentThread({
    id,
    documentPath: 'note.md',
    anchor: buildTextAnchor(doc, start, start + quote.length),
    status: 'pending',
    now: 1,
  });
}

describe('comment review', () => {
  const doc = '说明：保留 7 天。另外超过 7 天自动清理。';

  it('defaults to the original-selection edit and leaves related edits unchecked', () => {
    const thread = makeThread('t1', '7 天', doc);
    const review = buildReview({
      docPath: 'note.md',
      baseContent: doc,
      mode: 'single',
      threads: [thread],
      rawEdits: [
        { threadId: 't1', find: '保留 7 天', replace: '保留 30 天', scope: 'selection' },
        {
          threadId: 't1',
          find: '超过 7 天自动清理',
          replace: '超过 30 天自动清理',
          scope: 'related',
        },
      ],
      skipped: [],
      now: 10,
    });
    expect(review.items).toHaveLength(2);
    expect(review.items.map((i) => i.selected)).toEqual([true, false]);
    expect(review.applyResolved).toBe(false);
  });

  it('applies only selected edits and leaves unselected comments/status untouched', () => {
    const t1 = makeThread('t1', '7 天', doc);
    const t2 = makeThread('t2', '另外', doc);
    const review = buildReview({
      docPath: 'note.md',
      baseContent: doc,
      mode: 'batch',
      threads: [t1, t2],
      rawEdits: [
        { threadId: 't1', find: '保留 7 天', replace: '保留 30 天', scope: 'selection' },
        { threadId: 't1', find: '超过 7 天自动清理', replace: '超过 30 天自动清理', scope: 'related' },
        { threadId: 't2', find: '另外', replace: '并且', scope: 'selection' },
      ],
    });
    // Select the selection items for both threads, leave the related one off.
    expect(review.items.map((i) => i.selected)).toEqual([true, false, true]);
    const result = applyReviewEdits(review, doc);
    expect(result.ok).toBe(true);
    expect(result.content).toBe('说明：保留 30 天。并且超过 7 天自动清理。');
    expect(result.resolvedThreadIds).toEqual([]);
  });

  it('only marks successfully applied threads resolved when the user opts in', () => {
    const t1 = makeThread('t1', '7 天', doc);
    const t2 = makeThread('t2', '另外', doc);
    const review = buildReview({
      docPath: 'note.md',
      baseContent: doc,
      mode: 'batch',
      threads: [t1, t2],
      rawEdits: [
        { threadId: 't1', find: '保留 7 天', replace: '保留 30 天', scope: 'selection' },
        { threadId: 't2', find: '另外', replace: '并且', scope: 'selection' },
      ],
    });
    review.applyResolved = true;
    review.items[1].selected = false;
    const result = applyReviewEdits(review, doc);
    expect(result.ok).toBe(true);
    expect(result.resolvedThreadIds).toEqual(['t1']);
  });

  it('rejects stale suggestions instead of overwriting newer edits', () => {
    const thread = makeThread('t1', '7 天', doc);
    const review = buildReview({
      docPath: 'note.md',
      baseContent: doc,
      mode: 'single',
      threads: [thread],
      rawEdits: [{ threadId: 't1', find: '保留 7 天', replace: '保留 30 天', scope: 'selection' }],
    });
    const result = applyReviewEdits(review, `${doc} 新增内容`);
    expect(result.ok).toBe(false);
    expect(result.content).toBeUndefined();
    expect(result.reviewError).toContain('正文已变更');
  });

  it('reports conflicting overlapping selections and applies nothing', () => {
    const doc2 = '甲乙丙丁';
    const t1 = makeThread('t1', '甲乙丙', doc2);
    const review = buildReview({
      docPath: 'note.md',
      baseContent: doc2,
      mode: 'single',
      threads: [t1],
      rawEdits: [
        { threadId: 't1', find: '甲乙', replace: 'A', scope: 'selection' },
        { threadId: 't1', find: '乙丙', replace: 'B', scope: 'related' },
      ],
    });
    expect(review.items[0].conflictWith).toEqual([review.items[1].id]);
    review.items[1].selected = true;
    const result = applyReviewEdits(review, doc2);
    expect(result.ok).toBe(false);
    expect(result.reviewError).toContain('组合无效');
    expect(result.errors).toHaveLength(2);
  });

  it('flags missing and non-unique finds with visible reasons', () => {
    const thread = makeThread('t1', '7 天', doc);
    const review = buildReview({
      docPath: 'note.md',
      baseContent: doc,
      mode: 'single',
      threads: [thread],
      rawEdits: [
        { threadId: 't1', find: '不存在的文字', replace: 'x', scope: 'selection' },
        { threadId: 't1', find: '7 天', replace: '30 天', scope: 'related' },
      ],
    });
    expect(review.items[0].status).toBe('missing');
    expect(review.items[0].reason).toBeTruthy();
    expect(review.items[1].status).toBe('conflict');
    expect(review.items[1].reason).toContain('多次');
  });
});

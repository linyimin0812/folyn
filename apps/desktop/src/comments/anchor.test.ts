import { describe, expect, it } from 'vitest';
import {
  buildTextAnchor,
  createCommentThread,
  locateAnchorInText,
  resolveThreadLocate,
} from './anchor';

function threadFor(doc: string, quote: string, index = 0) {
  const start = doc.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  const anchor = buildTextAnchor(doc, start, start + quote.length);
  return {
    thread: createCommentThread({
      id: 't1',
      documentPath: 'note.md',
      anchor,
      now: 1,
    }),
    anchor,
  };
}

describe('comment anchoring', () => {
  it('follows text after paragraphs are inserted or bold formatting changes', () => {
    const original = '前言。这里保留 7 天，然后继续说明。';
    const { thread } = threadFor(original, '7 天');
    const edited = '新增段落。\n\n前言。这里保留 7 天，然后继续说明。';
    const result = resolveThreadLocate(edited, thread);
    expect(result.thread.locateState).toBe('anchored');
    expect(result.thread.located?.text).toBe('7 天');
    expect(result.thread.located?.start).toBe(edited.indexOf('7 天'));
  });

  it('follows repeated rewrites while keeping the original quote', () => {
    const original = '说明：保留 7 天。另外超过 7 天自动清理。';
    const { thread } = threadFor(original, '7 天');
    const second = '说明：保留 30 天。另外超过 7 天自动清理。';
    const r1 = resolveThreadLocate(second, thread);
    expect(r1.thread.locateState).toBe('modified');
    expect(r1.thread.originalQuote).toBe('7 天');
    expect(r1.thread.located?.text).toBe('30 天');

    const third = '说明：保留 60 天。另外超过 7 天自动清理。';
    const r2 = resolveThreadLocate(third, r1.thread);
    expect(r2.thread.locateState).toBe('modified');
    expect(r2.thread.originalQuote).toBe('7 天');
    expect(r2.thread.located?.text).toBe('60 天');
  });

  it('marks the thread unanchored when the paragraph is deleted and restores on undo', () => {
    const original = '第一段保留 7 天。\n\n第二段。';
    const { thread } = threadFor(original, '7 天');
    const deleted = '第一段。\n\n第二段。';
    const r1 = resolveThreadLocate(deleted, thread);
    expect(r1.thread.locateState).toBe('unanchored');
    expect(r1.thread.located).toBeNull();
    const restored = resolveThreadLocate(original, r1.thread);
    expect(restored.thread.locateState).toBe('anchored');
    expect(restored.thread.located?.text).toBe('7 天');
  });

  it('stays unanchored for multiple indistinguishable candidates', () => {
    const fill = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const doc = `${fill}x${fill}${fill}x${fill}`;
    const start = doc.indexOf('x');
    const anchor = buildTextAnchor(doc, start, start + 1);
    const moved = `prefix ${doc} suffix`;
    const result = locateAnchorInText(moved, anchor);
    expect(result.state).toBe('unanchored');
  });

  it('manual relink takes priority over the original selector', () => {
    const original = '甲乙丙丁';
    const { thread } = threadFor(original, '甲乙');
    const manualAnchor = buildTextAnchor(original, original.indexOf('丙丁'), original.length);
    const manualThread = {
      ...thread,
      anchor: manualAnchor,
      manual: true,
      locateState: 'modified' as const,
      located: { start: manualAnchor.start, end: manualAnchor.end, text: manualAnchor.quote },
    };
    const moved = `前${original}`;
    const r = resolveThreadLocate(moved, manualThread);
    expect(r.thread.locateState).toBe('modified');
    expect(r.thread.located?.text).toBe('丙丁');
    // Original text still exists but manual link is currently absent.
    const broken = '甲乙';
    const r2 = resolveThreadLocate(broken, manualThread);
    expect(r2.thread.locateState).toBe('unanchored');
  });
});

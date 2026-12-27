import { useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useCommentStore } from '@/store/commentStore';
import type { ReviewEdit } from '@/comments/review';

function EditItem({
  item,
  disabled,
}: {
  item: ReviewEdit;
  disabled: boolean;
}) {
  const toggleReviewItem = useCommentStore((s) => s.toggleReviewItem);
  const conflict = (item.conflictWith?.length ?? 0) > 0;
  return (
    <div
      className={`rounded-[8px] border p-2 space-y-1.5 ${
        item.error ? 'border-red/50' : 'border-brd'
      } ${item.selected ? 'bg-accdim/40' : 'bg-panel'}`}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={item.selected}
          disabled={disabled}
          onChange={() => toggleReviewItem(item.id)}
        />
        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`px-1.5 py-0.5 rounded text-[10.5px] border ${
                item.scope === 'selection'
                  ? 'border-acc text-acc'
                  : 'border-brd text-t2'
              }`}
            >
              {item.scope === 'selection' ? '原选区' : '关联修改'}
            </span>
            {item.label && <span className="text-[12px] text-t1">{item.label}</span>}
            {item.status === 'missing' && (
              <span className="text-[11px] text-red">无法定位</span>
            )}
            {item.status === 'conflict' && (
              <span className="text-[11px] text-amber">无法确定位置</span>
            )}
            {conflict && (
              <span className="text-[11px] text-amber">与其他修改范围重叠</span>
            )}
          </div>
          <div className="rounded bg-red/10 border border-red/20 px-2 py-1 text-[12px] text-t1 whitespace-pre-wrap break-words">
            <span className="select-none text-red mr-1">−</span>
            {item.find}
          </div>
          <div className="rounded bg-green/10 border border-green/20 px-2 py-1 text-[12px] text-t1 whitespace-pre-wrap break-words">
            <span className="select-none text-green mr-1">+</span>
            {item.replace}
          </div>
          {item.explanation && (
            <div className="text-[11.5px] text-t2 break-words">{item.explanation}</div>
          )}
          {item.reason && (
            <div className="text-[11.5px] text-amber break-words">{item.reason}</div>
          )}
          {item.error && (
            <div className="text-[11.5px] text-red break-words">{item.error}</div>
          )}
        </div>
      </div>
    </div>
  );
}

export function CommentReviewModal() {
  const review = useCommentStore((s) => s.review);
  const reviewApplying = useCommentStore((s) => s.reviewApplying);
  const threadsByPath = useCommentStore((s) => s.threadsByPath);
  const closeReview = useCommentStore((s) => s.closeReview);
  const setReviewApplyResolved = useCommentStore((s) => s.setReviewApplyResolved);
  const applyReviewSelection = useCommentStore((s) => s.applyReviewSelection);

  useEffect(() => {
    if (!review) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !reviewApplying) {
        e.preventDefault();
        closeReview();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [review, reviewApplying, closeReview]);

  const threads = review ? threadsByPath[review.docPath] ?? [] : [];
  const grouped = useMemo(() => {
    if (!review) return [];
    const map = new Map<string, ReviewEdit[]>();
    for (const item of review.items) {
      const list = map.get(item.threadId);
      if (list) list.push(item);
      else map.set(item.threadId, [item]);
    }
    return Array.from(map.entries()).map(([threadId, items]) => ({
      threadId,
      thread: threads.find((t) => t.id === threadId),
      items,
    }));
  }, [review, threads]);

  if (!review) return null;

  const selectedCount = review.items.filter((i) => i.selected).length;
  const hasApplicable = review.items.some((i) => i.status === 'ok');

  const modal = (
    <div
      className="fixed inset-0 z-[270] flex items-center justify-center bg-black/30 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !reviewApplying) closeReview();
      }}
    >
      <div className="w-full max-w-[720px] max-h-[82vh] flex flex-col rounded-[12px] border border-brd bg-bg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-brd">
          <div>
            <div className="text-[14px] font-medium text-t1">审阅修改建议</div>
            <div className="text-[11.5px] text-t3 mt-0.5">
              {review.mode === 'batch'
                ? '批量处理待处理评论；默认只勾选原选区修改，关联修改需逐项确认。'
                : '按评论审阅修改；确认前不会改动正文。'}
            </div>
          </div>
          <button
            type="button"
            disabled={reviewApplying}
            onClick={closeReview}
            className="px-2 py-1 rounded text-[14px] leading-none text-t3 hover:text-t1 hover:bg-hov disabled:opacity-40"
            aria-label="关闭审阅"
          >
            ×
          </button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-4">
          {review.error && (
            <div className="rounded border border-red/40 bg-red/5 px-3 py-2 text-[12px] text-red break-words">
              {review.error}
            </div>
          )}
          {grouped.map(({ threadId, thread, items }) => (
            <div key={threadId} className="space-y-2">
              <div className="flex items-start gap-2">
                <div className="text-[11px] text-t3 shrink-0 pt-0.5">对应评论</div>
                <div className="flex-1 min-w-0">
                  <div className="text-[12.5px] text-t1 whitespace-pre-wrap break-words">
                    {thread?.originalQuote ?? items[0]?.find}
                  </div>
                  {thread?.replies[0] && (
                    <div className="text-[12px] text-t2 mt-0.5 break-words">
                      {thread.replies[0].text}
                    </div>
                  )}
                  {thread?.locateState === 'modified' && thread.located && (
                    <div className="text-[11px] text-amber mt-0.5">
                      当前文字：{thread.located.text}
                    </div>
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                {items.map((item) => (
                  <EditItem
                    key={item.id}
                    item={item}
                    disabled={
                      reviewApplying ||
                      item.status === 'missing' ||
                      item.status === 'conflict'
                    }
                  />
                ))}
              </div>
            </div>
          ))}

          {grouped.length === 0 && review.skipped.length === 0 && (
            <div className="text-[12.5px] text-t3 text-center py-6">
              没有可应用的修改建议。
            </div>
          )}

          {review.skipped.length > 0 && (
            <div className="rounded border border-amber/40 bg-amber/5 p-2 space-y-1">
              <div className="text-[11.5px] text-amber">跳过 / 失败的项目</div>
              {review.skipped.map((skip, index) => (
                <div key={`${skip.threadId ?? 'skip'}-${index}`} className="text-[11.5px] text-t2 break-words">
                  {skip.quote ? `「${skip.quote}」：` : ''}
                  {skip.reason}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-t border-brd">
          <label className="flex items-center gap-1.5 text-[12px] text-t2 select-none">
            <input
              type="checkbox"
              checked={review.applyResolved}
              disabled={reviewApplying}
              onChange={(e) => setReviewApplyResolved(e.target.checked)}
            />
            同时标记对应评论为已解决
          </label>
          <span className="flex-1" />
          <button
            type="button"
            disabled={reviewApplying}
            onClick={closeReview}
            className="px-3 py-1.5 rounded text-[12.5px] text-t2 hover:bg-hov disabled:opacity-40"
          >
            取消
          </button>
          <button
            type="button"
            disabled={reviewApplying || selectedCount === 0 || !hasApplicable}
            onClick={() => void applyReviewSelection()}
            className="px-3 py-1.5 rounded text-[12.5px] bg-acc text-white disabled:opacity-40"
          >
            {reviewApplying ? '应用中…' : `应用选中的 ${selectedCount} 项`}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modal, document.body);
}

import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { MessageSquarePlus } from 'lucide-react';
import { useCommentStore } from '@/store/commentStore';
import type { CommentThread } from '@/comments/anchor';
import { CommentComposer, CommentDiscussion } from './CommentContent';

/**
 * Selection toolbar + side cards, shared by Markdown and HTML previews.
 * Rendered in a body portal so it floats above the preview and is positioned
 * in viewport coordinates from the selection/marker rect.
 */
export function CommentFloatingUi() {
  const { t } = useTranslation('editor');
  const panelOpen = useCommentStore((s) => s.panelOpen);
  const draft = useCommentStore((s) => s.draft);
  const card = useCommentStore((s) => s.card);
  const relinkTargetId = useCommentStore((s) => s.relinkTargetId);
  const threadsByPath = useCommentStore((s) => s.threadsByPath);
  const openCardNew = useCommentStore((s) => s.openCardNew);
  const closeCard = useCommentStore((s) => s.closeCard);
  const relinkThread = useCommentStore((s) => s.relinkThread);
  const cancelRelink = useCommentStore((s) => s.cancelRelink);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!card) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && cardRef.current?.contains(target)) return;
      // Selection toolbar interactions are handled by their own buttons.
      if (target instanceof Element && target.closest('[data-folyn-comment-toolbar]')) return;
      closeCard();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [card, closeCard]);

  let thread: CommentThread | undefined;
  if (card?.kind === 'thread' && card.threadId) {
    for (const threads of Object.values(threadsByPath)) {
      thread = threads.find((t) => t.id === card.threadId);
      if (thread) break;
    }
  }

  const showToolbar = !!draft && !panelOpen && !card;
  const showRelinkToolbar = !!draft && !!relinkTargetId;
  const toolbarRect = draft?.rect;
  const cardRect = card?.rect;

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || !cardRect) return;
    // Measure after wrapping the quote. Replies and window resizing can change
    // the available space while the card is still open.
    const position = () => {
      const gap = 10;
      const { width, height } = el.getBoundingClientRect();
      const below = cardRect.bottom + gap;
      const above = cardRect.top - gap - height;
      const maxTop = window.innerHeight - height - gap;
      const top = below <= maxTop || above < gap ? below : above;
      el.style.top = `${Math.max(gap, Math.min(top, maxTop))}px`;
      el.style.left = `${Math.max(gap, Math.min(cardRect.left, window.innerWidth - width - gap))}px`;
    };
    position();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null;
    observer?.observe(el);
    window.addEventListener('resize', position);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [cardRect]);

  if (!draft && !card) return null;

  const nodes: React.ReactNode[] = [];

  if ((showToolbar || showRelinkToolbar) && toolbarRect) {
    const margin = relinkTargetId ? 126 : 62;
    const left = Math.max(margin, Math.min(toolbarRect.left, window.innerWidth - margin));
    // Keep the action inside the viewport even for a multi-screen selection.
    const above = toolbarRect.top >= 58;
    const top = above
      ? Math.min(toolbarRect.top - 12, window.innerHeight - 8)
      : Math.max(8, Math.min(toolbarRect.bottom + 16, window.innerHeight - 46));
    nodes.push(
      <div
        key="toolbar"
        data-folyn-comment-toolbar=""
        className="folyn-comment-surface fixed z-[260] flex items-center gap-1 whitespace-nowrap rounded-[10px] border border-brd p-1 shadow-lg"
        style={{ left, top, transform: above ? 'translate(-50%, -100%)' : 'translateX(-50%)' }}
      >
        {relinkTargetId ? (
          <>
            <button
              type="button"
              onClick={() => draft && void relinkThread(relinkTargetId, draft.anchor)}
              className="comment-primary rounded-md px-2 py-1 text-[12px]"
            >
              {t('comments.confirmLink')}
            </button>
            <button
              type="button"
              onClick={cancelRelink}
              className="px-2 py-1 rounded text-[12px] text-t2 hover:bg-hov"
            >
              {t('common:common.cancel')}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={openCardNew}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium text-t1 hover:bg-hov active:bg-accdim motion-safe:active:scale-95"
          >
            <MessageSquarePlus size={14} className="text-acc" />
            {t('comments.label')}
          </button>
        )}
      </div>,
    );
  }

  if (!panelOpen && card && cardRect) {
    let content: React.ReactNode = null;
    if (card.kind === 'new' && draft) {
      content = <CommentComposer draft={draft} onCancel={closeCard} focus />;
    } else if (card.kind === 'thread' && thread) {
      content = <CommentDiscussion key={thread.id} thread={thread} onClose={closeCard} />;
    }
    if (content) {
      nodes.push(
        <div
          key="card"
          ref={cardRef}
          role="dialog"
          aria-label={t(card.kind === 'new' ? 'comments.new' : 'comments.label')}
          data-folyn-comments-ui=""
          className="folyn-comment-surface comment-popover fixed z-[261] overflow-auto overscroll-contain"
        >
          {content}
        </div>,
      );
    }
  }

  if (typeof document === 'undefined') return null;
  return createPortal(<>{nodes}</>, document.body);
}

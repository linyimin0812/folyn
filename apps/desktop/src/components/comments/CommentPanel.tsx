import { useEffect, useMemo, useRef, useState } from 'react';
import { Link2, MessageSquare, MessagesSquare, Sparkles, Trash2, WandSparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCommentStore, type CommentFilter } from '@/store/commentStore';
import { useEditorStore } from '@/store/editorStore';
import { CommentComposer, CommentDiscussion, ReplyField } from './CommentContent';
import type { CommentThread } from '@/comments/anchor';

interface CommentPanelProps {
  docPath: string;
}

const EMPTY_THREADS: CommentThread[] = [];

function getDocContent(docPath: string): string {
  return useEditorStore.getState().tabs.find((t) => t.path === docPath)?.content ?? '';
}

function ThreadActions({ thread }: { thread: CommentThread }) {
  const { t } = useTranslation('editor');
  const { id, documentPath } = thread;
  const deleteThread = useCommentStore((s) => s.deleteThread);
  const startRelink = useCommentStore((s) => s.startRelink);
  const cancelRelink = useCommentStore((s) => s.cancelRelink);
  const relinking = useCommentStore((s) => s.relinkTargetId === id);
  const askAi = useCommentStore((s) => s.askAi);
  const generateSuggestions = useCommentStore((s) => s.generateSuggestions);
  const aiBusy = useCommentStore((s) => !!s.aiBusyThreads[id]);
  const aiError = useCommentStore((s) => s.aiErrorByThread[id]);
  const reviewBusy = useCommentStore((s) => s.reviewBusy);
  const [askOpen, setAskOpen] = useState(false);
  const missing = thread.locateState === 'unanchored';

  return (
    <>
      {askOpen && (
        <ReplyField ask busy={aiBusy} onCancel={() => setAskOpen(false)}
          onSubmit={(text) => {
            void askAi(id, text);
            setAskOpen(false);
          }}
        />
      )}
      {aiBusy && <p role="status" className="text-xs text-t2">{t('comments.thinking')}</p>}
      {aiError && <p role="alert" className="text-xs text-red">{aiError}</p>}
      {relinking && (
        <div className="rounded-lg bg-surf2 px-3 py-2 text-[length:var(--fs-row)] text-t2">
          {/\.html?$/i.test(documentPath) ? t('comments.relinkHint') : t('comments.relinkText')}
          <button type="button" onClick={cancelRelink} className="ml-2 text-acc hover:underline">
            {t('common:common.cancel')}
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 border-t border-brd pt-2">
        {missing && !relinking && (
          <button type="button" onClick={() => startRelink(id)} className="comment-action text-acc">
            <Link2 size={14} />{t('comments.relink')}
          </button>
        )}
        <button type="button" onClick={() => setAskOpen(!askOpen)} aria-expanded={askOpen}
          disabled={aiBusy} className="comment-action">
          <Sparkles size={14} />{t('comments.ask')}
        </button>
        <button type="button" className="comment-action"
          onClick={() => void generateSuggestions(documentPath, [id], getDocContent(documentPath))}
          disabled={reviewBusy || missing} title={missing ? t('comments.linkFirst') : t('comments.suggest')}>
          <WandSparkles size={14} />{t('comments.suggest')}
        </button>
        <button type="button" onClick={() => void deleteThread(id)}
          aria-label={t('common:common.delete')} title={t('common:common.delete')}
          className="comment-icon ml-auto hover:text-red">
          <Trash2 size={14} />
        </button>
      </div>
    </>
  );
}

export function CommentPanel({ docPath }: CommentPanelProps) {
  const { t } = useTranslation('editor');
  const draft = useCommentStore((s) => !s.relinkTargetId && s.draft?.docPath === docPath ? s.draft : null);
  const setDraft = useCommentStore((s) => s.setDraft);
  const requestReveal = useCommentStore((s) => s.requestReveal);
  const emptyHint = /\.html?$/i.test(docPath)
    ? t('comments.emptyPanel')
    : t('comments.emptyText');
  const ensureLoaded = useCommentStore((s) => s.ensureLoaded);
  const threads = useCommentStore((s) => s.threadsByPath[docPath] ?? EMPTY_THREADS);
  const filter = useCommentStore((s) => s.filter);
  const setFilter = useCommentStore((s) => s.setFilter);
  const selectedThreadId = useCommentStore((s) => s.selectedThreadId);
  const setPanelOpen = useCommentStore((s) => s.setPanelOpen);
  const reviewBusy = useCommentStore((s) => s.reviewBusy);
  const reviewError = useCommentStore((s) => s.reviewError);
  const generateSuggestions = useCommentStore((s) => s.generateSuggestions);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void ensureLoaded(docPath);
  }, [docPath, ensureLoaded]);

  useEffect(() => {
    if (!selectedThreadId) return;
    const items = panelRef.current?.querySelectorAll<HTMLElement>('[data-thread-id]');
    let el: HTMLElement | undefined;
    items?.forEach((item) => {
      if (item.dataset.threadId === selectedThreadId) el = item;
    });
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedThreadId]);

  const pendingThreads = threads.filter((t) => t.status === 'pending');
  const filtered = useMemo(() => {
    const byFilter = threads.filter((t) => {
      if (filter === 'pending') return t.status === 'pending';
      if (filter === 'resolved') return t.status === 'resolved';
      if (filter === 'unanchored') return t.locateState === 'unanchored';
      return true;
    });
    return byFilter.slice().sort((a, b) => {
      const sa = a.located?.start ?? Number.MAX_SAFE_INTEGER;
      const sb = b.located?.start ?? Number.MAX_SAFE_INTEGER;
      if (sa !== sb) return sa - sb;
      return a.createdAt - b.createdAt;
    });
  }, [threads, filter]);

  const filters: CommentFilter[] = ['all', 'pending', 'resolved', 'unanchored'];

  return (
    <aside ref={panelRef} aria-label={t('comments.label')} data-folyn-comments-ui=""
      className="comment-panel flex min-h-0 flex-col overflow-hidden border-l border-brd bg-surf">
      <header className="space-y-2.5 border-b border-brd bg-panel px-3 pb-3 pt-2.5">
        <div className="flex items-center gap-2">
          <MessageSquare size={16} className="shrink-0 text-t2" />
          <h2 className="font-semibold">{t('comments.label')}</h2>
          <span className="text-[length:var(--fs-row)] tabular-nums text-t3">{threads.length}</span>
          <div className="flex-1" />
          {pendingThreads.length > 0 && (
            <button type="button" disabled={reviewBusy} className="comment-action text-acc"
              onClick={() => void generateSuggestions(docPath, pendingThreads.map((thread) => thread.id), getDocContent(docPath))}>
              <WandSparkles size={14} className="shrink-0" />
              {reviewBusy ? t('comments.generating') : t('comments.batch', { total: pendingThreads.length })}
            </button>
          )}
          <button type="button" onClick={() => setPanelOpen(false)}
            className="comment-icon" title={t('comments.closePanel')} aria-label={t('comments.closePanel')}>
            <X size={16} />
          </button>
        </div>
        <div className="comment-filters">
          {filters.map((value) => (
            <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {t(`comments.${value}`)}
              {value === 'pending' && !!pendingThreads.length && (
                <span className="ml-1 tabular-nums">{pendingThreads.length}</span>
              )}
            </button>
          ))}
        </div>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3">
        {reviewError && <p role="alert" className="rounded-lg bg-panel p-3 text-xs text-red">{reviewError}</p>}
        {draft && (
          <div className="comment-card" data-selected="true">
            <CommentComposer key={docPath} draft={draft} focus={/\.html?$/i.test(docPath)} onCancel={() => setDraft(null)} />
          </div>
        )}
        {filtered.length === 0 && !draft && (
          <div className="mx-auto max-w-[240px] space-y-3 py-12 text-center text-[length:var(--fs-sub)] leading-relaxed text-t2">
            <MessagesSquare size={28} strokeWidth={1.5} className="mx-auto text-t3" />
            <p>{threads.length === 0 ? emptyHint : t('comments.emptyFilter')}</p>
          </div>
        )}
        {filtered.map((thread) => (
          <article key={thread.id} data-thread-id={thread.id} data-selected={selectedThreadId === thread.id}
            className="comment-card"
            onClick={(e) => {
              if ((e.target as Element).closest('button,input,textarea,a,select,label')) return;
              if (thread.locateState !== 'unanchored') requestReveal(thread.id);
            }}>
            <CommentDiscussion thread={thread}>
              <ThreadActions thread={thread} />
            </CommentDiscussion>
          </article>
        ))}
      </div>
    </aside>
  );
}

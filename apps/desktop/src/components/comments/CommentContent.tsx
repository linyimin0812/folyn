import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, ChevronDown, ChevronRight, MessageSquarePlus, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CommentStatus, CommentThread } from '@/comments/anchor';
import { useCommentStore, type CommentDraft } from '@/store/commentStore';

function CloseButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" className="comment-icon" onClick={onClick} title={label} aria-label={label}>
      <X size={16} />
    </button>
  );
}

export function CommentComposer({ draft, onCancel, focus }: {
  draft: CommentDraft;
  onCancel: () => void;
  focus: boolean;
}) {
  const { t } = useTranslation('editor');
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const createThread = useCommentStore((s) => s.createThread);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (focus) inputRef.current?.focus();
  }, [focus, draft]);

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await createThread({
        docPath: draft.docPath, anchor: draft.anchor, text,
        status: pending ? 'pending' : 'normal',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <MessageSquarePlus className="text-acc" size={16} />
        <strong className="flex-1 font-semibold">{t('comments.new')}</strong>
        <CloseButton onClick={onCancel} label={t('common:common.cancel')} />
      </div>
      <blockquote className="comment-quote">{draft.anchor.quote}</blockquote>
      <textarea
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        aria-label={t('comments.new')}
        placeholder={t('comments.write')}
        className="comment-field block w-full resize-none px-3 py-2"
      />
      <div className="flex items-center justify-between gap-3">
        <label className="flex cursor-pointer select-none items-center gap-2 text-[length:var(--fs-row)] text-t2">
          <input
            type="checkbox"
            checked={pending}
            onChange={(e) => setPending(e.target.checked)}
            className="size-[14px] shrink-0 accent-acc"
          />
          {t('comments.markPending')}
        </label>
        <button type="button" disabled={!text.trim() || busy} onClick={() => void submit()}
          className="comment-primary shrink-0 rounded-lg px-4 py-1.5">
          {t('comments.submit')}
        </button>
      </div>
    </div>
  );
}

export function ReplyField({ ask = false, busy, onSubmit, onCancel }: {
  ask?: boolean;
  busy?: boolean;
  onSubmit: (text: string) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation('editor');
  const [text, setText] = useState('');
  const label = ask ? t('comments.ask') : t('comments.reply');
  const submit = () => {
    if (!text.trim() || busy) return;
    onSubmit(text);
    setText('');
  };
  return (
    <div className="comment-field flex items-center gap-2 py-1 pl-3 pr-1">
      {ask && <Sparkles size={14} className="text-acc" />}
      <input
        autoFocus={ask}
        aria-label={label}
        placeholder={ask ? t('comments.question') : t('comments.replyHint')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') onCancel?.();
        }}
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-t3"
      />
      <button type="button" onClick={submit} disabled={!text.trim() || busy} aria-label={label}
        title={label} className="comment-primary grid size-[25px] place-items-center rounded-full">
        <ArrowUp size={16} strokeWidth={2.4} />
      </button>
    </div>
  );
}

function CommentTime({ time }: { time: number }) {
  const { i18n } = useTranslation();
  const date = new Date(time);
  return (
    <time className="text-[length:var(--fs-meta)] tabular-nums text-t3" title={date.toLocaleString(i18n.language)}>
      {date.toLocaleString(i18n.language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
    </time>
  );
}

export function CommentDiscussion({ thread, onClose, children }: {
  thread: CommentThread;
  onClose?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation('editor');
  const setThreadStatus = useCommentStore((s) => s.setThreadStatus);
  const addReply = useCommentStore((s) => s.addReply);
  const [expanded, setExpanded] = useState(true);
  const [main, ...replies] = thread.replies;
  const toggleLabel = expanded ? t('comments.collapse') : t('comments.expand');
  const statuses = ['normal', 'pending', 'resolved'] as const;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <label className="comment-status" data-status={thread.status}>
          {t(`comments.${thread.status}`)}
          <ChevronDown size={13} />
          <select
            aria-label={t('comments.status')}
            value={thread.status}
            onChange={(e) => void setThreadStatus(thread.id, e.target.value as CommentStatus)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          >
            {statuses.map((status) => <option key={status} value={status}>{t(`comments.${status}`)}</option>)}
          </select>
        </label>
        <div className="flex-1"><CommentTime time={thread.createdAt} /></div>
        {onClose ? <CloseButton onClick={onClose} label={t('common:common.close')} /> : (
          <button type="button" className="comment-icon" aria-expanded={expanded}
            aria-label={toggleLabel} title={toggleLabel} onClick={() => setExpanded(!expanded)}>
            {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        )}
      </div>
      <blockquote className="comment-quote" data-location={thread.locateState}>
        {thread.locateState === 'modified' ? (
          <>
            <div className="text-[length:var(--fs-desc)] font-medium">{t('comments.modified')}</div>
            <del className="block text-t3">{thread.originalQuote}</del>
            <div className="mt-1 text-t1">{thread.located?.text ?? thread.anchor.quote}</div>
          </>
        ) : thread.originalQuote}
      </blockquote>
      {thread.locateState === 'unanchored' && (
        <p className="text-[length:var(--fs-desc)] text-t2">{t('comments.missing')}</p>
      )}
      {expanded && (
        <>
          {main && <p className="whitespace-pre-wrap leading-relaxed">{main.text}</p>}
          {replies.length > 0 && (
            <div className="space-y-2.5 border-l border-brd2 pl-3">
              {replies.map((reply) => (
                <div key={reply.id} className="text-[length:var(--fs-row)]">
                  <div className="flex items-center gap-2 text-t3">
                    {reply.author === 'ai'
                      ? <span className="flex items-center gap-1 text-acc"><Sparkles size={12} /> AI</span>
                      : t('comments.reply')}
                    <CommentTime time={reply.createdAt} />
                  </div>
                  <p className="whitespace-pre-wrap leading-relaxed">{reply.text}</p>
                </div>
              ))}
            </div>
          )}
          <ReplyField onSubmit={(text) => void addReply(thread.id, text)} />
          {children}
        </>
      )}
    </div>
  );
}

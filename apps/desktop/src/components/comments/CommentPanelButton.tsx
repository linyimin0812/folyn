import { MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCommentStore } from '@/store/commentStore';

export function CommentPanelButton({ docPath, compact = false }: { docPath: string; compact?: boolean }) {
  const { t } = useTranslation('editor');
  const threads = useCommentStore((s) => s.threadsByPath[docPath]);
  const panelOpen = useCommentStore((s) => s.panelOpen);
  const togglePanel = useCommentStore((s) => s.togglePanel);
  const title = t(panelOpen ? 'comments.closePanel' : 'comments.open');
  const pending = threads?.some((thread) => thread.status === 'pending');
  return (
    <button
      type="button"
      onClick={togglePanel}
      aria-pressed={compact ? panelOpen : undefined}
      className={compact ? undefined : 'folyn-comment-surface flex h-7 items-center gap-1 rounded-lg border border-brd px-2 text-xs text-t2 shadow-sm hover:border-acc hover:text-acc motion-safe:active:scale-95'}
      title={title}
    >
      <MessageSquare size={compact ? 16 : 14} strokeWidth={1.8} />
      {compact ? <span className="sr-only">{title}</span> : t('comments.label')}
      {!!threads?.length && (
        <span className={`min-w-4 rounded-full px-1 text-center text-[10px] text-white ${pending ? 'bg-amber' : 'bg-acc'}`}>
          {threads.length}
        </span>
      )}
    </button>
  );
}

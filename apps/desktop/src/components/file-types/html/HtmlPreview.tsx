import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SquareDashedMousePointer } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CommentPanelButton } from '@/components/comments/CommentPanelButton';
import { PreviewActionsContext } from '@/components/work-area/PreviewActionsContext';
import type { PreviewProps } from '../types';
import { injectPreviewBootstrap } from './injectPreviewBootstrap';
import { usePreviewActive } from '../markdown/PreviewActiveContext';
import { useCommentsEnabled } from '@/comments/CommentsEnabledContext';
import { useCommentStore } from '@/store/commentStore';
import { buildTextAnchor, resolveThreadLocate, type CommentThread } from '@/comments/anchor';
import { isExternalPath } from '@/utils/isExternalPath';
import { generateShortId } from '@/utils/idGenerator';

const EMPTY_THREADS: CommentThread[] = [];

export function HtmlPreview({ content, filePath, vaultRoot }: PreviewProps) {
  const { t } = useTranslation('editor');
  const active = usePreviewActive();
  const actionsTarget = useContext(PreviewActionsContext);
  const [picking, setPicking] = useState(false);
  const [emptyBlock, setEmptyBlock] = useState(false);
  const commentsAllowed = useCommentsEnabled();
  const commentsEnabled =
    commentsAllowed && (isExternalPath(filePath) || !!vaultRoot);
  const channelRef = useRef<string>('');
  if (!channelRef.current) channelRef.current = `htmlc-${generateShortId()}`;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [docText, setDocText] = useState('');
  const textRef = useRef('');
  const [ready, setReady] = useState(false);
  const lastRevealTickRef = useRef(0);

  const srcDoc = useMemo(
    () =>
      injectPreviewBootstrap(
        content,
        commentsEnabled ? { commentChannel: channelRef.current } : undefined,
      ),
    [content, commentsEnabled],
  );

  useLayoutEffect(() => {
    textRef.current = '';
    setDocText('');
    setReady(false);
    setPicking(false);
  }, [content, filePath, commentsEnabled]);

  useEffect(() => {
    if (!active) setPicking(false);
    if (!commentsEnabled || !ready) return;
    iframeRef.current?.contentWindow?.postMessage({
      source: 'folyn-comments-host', channel: channelRef.current,
      type: 'pick-mode', enabled: active && picking,
    }, '*');
    if (!active || !picking) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setPicking(false);
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [commentsEnabled, active, ready, picking]);

  const threads = useCommentStore((s) => s.threadsByPath[filePath] ?? EMPTY_THREADS);
  const selectedThreadId = useCommentStore((s) => s.selectedThreadId);
  const hoveredThreadIds = useCommentStore((s) => s.hoveredThreadIds);
  const draft = useCommentStore((s) => s.draft);
  const revealRequest = useCommentStore((s) => s.revealRequest);
  const ensureLoaded = useCommentStore((s) => s.ensureLoaded);

  useEffect(() => {
    if (!commentsEnabled || !active) return;
    void ensureLoaded(filePath);
  }, [commentsEnabled, active, filePath, ensureLoaded]);

  useEffect(() => {
    if (!commentsEnabled || !active || !ready) return;
    useCommentStore.getState().relocateDocument(filePath, docText);
  }, [commentsEnabled, active, ready, filePath, docText]);

  useLayoutEffect(() => {
    if (!commentsEnabled) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as {
        source?: string;
        channel?: string;
        type?: string;
        text?: string;
        start?: number;
        end?: number;
        heading?: string;
        offset?: number;
        x?: number;
        y?: number;
      } | null;
      if (
        !data ||
        data.source !== 'folyn-html-preview' ||
        data.channel !== channelRef.current
      ) {
        return;
      }
      if (data.type === 'ready') {
        setReady(true);
        return;
      }
      if (data.type === 'text') {
        const text = typeof data.text === 'string' ? data.text : '';
        textRef.current = text;
        setDocText(text);
        return;
      }
      if (!active) return;
      if (picking && data.type === 'cancel-pick') {
        setPicking(false);
        return;
      }
      if (picking && data.type === 'empty-block') {
        setEmptyBlock(true);
        return;
      }
      if (picking && data.type === 'block') {
        const { start, end, x, y, heading } = data;
        const text = textRef.current;
        const frame = iframeRef.current?.getBoundingClientRect();
        if (!frame || typeof start !== 'number' || typeof end !== 'number' ||
            !Number.isInteger(start) || !Number.isInteger(end) ||
            start < 0 || end > text.length || end <= start || !text.slice(start, end).trim() ||
            typeof x !== 'number' || !Number.isFinite(x) ||
            typeof y !== 'number' || !Number.isFinite(y)) return;
        const left = frame.left + x;
        const top = frame.top + y;
        const store = useCommentStore.getState();
        setPicking(false);
        store.setDraft({
          docPath: filePath,
          anchor: buildTextAnchor(text, start, end, typeof heading === 'string' ? heading : undefined),
          rect: { left, top, right: left, bottom: top },
        });
        if (!store.panelOpen && !store.relinkTargetId) store.openCardNew();
        return;
      }
      if (!picking && data.type === 'click') {
        const offset = data.offset;
        if (typeof offset !== 'number') return;
        const store = useCommentStore.getState();
        const text = textRef.current;
        const current = store.threadsByPath[filePath] ?? EMPTY_THREADS;
        let best: { id: string; length: number } | null = null;
        const probes = offset > 0 ? [offset, offset - 1] : [offset];
        for (const probe of probes) {
          for (const thread of current) {
            if (thread.status === 'resolved') continue;
            const res = resolveThreadLocate(text, thread).thread;
            if (!res.located) continue;
            if (probe < res.located.start || probe >= res.located.end) continue;
            const length = res.located.end - res.located.start;
            if (!best || length < best.length) best = { id: thread.id, length };
          }
        }
        if (!best) return;
        if (store.panelOpen) {
          store.selectThread(best.id);
        } else {
          const frameRect = iframeRef.current?.getBoundingClientRect();
          const x = frameRect ? frameRect.left + (data.x ?? 0) : data.x ?? 0;
          const y = frameRect ? frameRect.top + (data.y ?? 0) : data.y ?? 0;
          store.openCardThread(best.id, { left: x, top: y, right: x, bottom: y });
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [commentsEnabled, filePath, picking, active]);

  // Send mark ranges to the iframe's document. Only the active pane owns the
  // visible comments; hidden panes skip until activated.
  useEffect(() => {
    if (!commentsEnabled || !ready || !active) return;
    const frame = iframeRef.current;
    const target = frame?.contentWindow;
    if (!target) return;
    const items: Array<{ id: string; start: number; end: number; state: string }> = [];
    const resolvedThreads = threads.map((thread) => resolveThreadLocate(docText, thread).thread);
    const hovered = new Set(hoveredThreadIds);
    for (const thread of resolvedThreads) {
      if (!thread.located) continue;
      const { start, end } = thread.located;
      if (thread.status !== 'resolved') {
        items.push({
          id: thread.id,
          start,
          end,
          state: thread.status === 'pending' ? 'pending' : 'normal',
        });
      }
      if (selectedThreadId === thread.id || hovered.has(thread.id)) {
        items.push({ id: thread.id, start, end, state: 'active' });
      }
    }
    if (
      draft &&
      draft.docPath === filePath &&
      docText.slice(draft.anchor.start, draft.anchor.end) === draft.anchor.quote
    ) {
      items.push({
        id: '__draft',
        start: draft.anchor.start,
        end: draft.anchor.end,
        state: 'draft',
      });
    }
    target.postMessage(
      {
        source: 'folyn-comments-host',
        channel: channelRef.current,
        type: 'highlight',
        items,
      },
      '*',
    );
  }, [
    commentsEnabled,
    ready,
    active,
    threads,
    docText,
    selectedThreadId,
    hoveredThreadIds,
    draft,
    filePath,
  ]);

  // Panel click reveal: scroll the corresponding range into view inside the
  // iframe.
  useEffect(() => {
    if (!commentsEnabled || !ready || !active || !revealRequest) return;
    if (revealRequest.tick === lastRevealTickRef.current) return;
    lastRevealTickRef.current = revealRequest.tick;
    const thread = threads.find((t) => t.id === revealRequest.threadId);
    if (!thread) return;
    const located = resolveThreadLocate(docText, thread).thread.located;
    if (!located) return;
    iframeRef.current?.contentWindow?.postMessage(
      {
        source: 'folyn-comments-host',
        channel: channelRef.current,
        type: 'scroll',
        start: located.start,
        end: located.end,
      },
      '*',
    );
  }, [commentsEnabled, ready, active, revealRequest, threads, docText]);

  const actions = commentsEnabled && active && (
    <div
      role="group"
      aria-label={t('comments.label')}
      className={`html-comment-actions ${actionsTarget ? 'mx-1' : 'folyn-comment-surface absolute right-2 top-2 z-20 rounded-lg border border-brd p-0.5 shadow-md'}`}
    >
      <button
        type="button"
        title={t('comments.pick')}
        aria-label={t('comments.pick')}
        aria-pressed={picking}
        disabled={!ready}
        onClick={() => {
          setEmptyBlock(false);
          setPicking(!picking);
        }}
      >
        <SquareDashedMousePointer size={16} strokeWidth={1.8} />
      </button>
      <CommentPanelButton docPath={filePath} compact />
    </div>
  );

  return (
    <>
      <iframe
        ref={iframeRef}
        className="html-preview-frame w-full h-full border-none bg-white"
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        title="HTML Preview"
      />
      {actions && (actionsTarget ? createPortal(actions, actionsTarget) : actions)}
      {actions && picking && (
        <div className="folyn-comment-surface pointer-events-none absolute bottom-3 left-1/2 z-20 flex w-max max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-2 rounded-xl border border-brd py-1 pl-3 pr-1 text-xs text-t2 shadow-lg">
          <span role="status">{t(emptyBlock ? 'comments.emptyBlock' : 'comments.pickHint')}</span>
          <button type="button" onClick={() => setPicking(false)}
            className="pointer-events-auto shrink-0 rounded-lg bg-surf2 px-2 py-1 hover:bg-hov">
            {t('comments.exit')} <kbd className="ml-1 text-[11px] text-t3">Esc</kbd>
          </button>
        </div>
      )}
    </>
  );
}

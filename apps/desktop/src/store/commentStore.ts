import { create } from 'zustand';
import {
  createCommentThread,
  relocateThreads,
  type CommentReply,
  type CommentStatus,
  type CommentThread,
  type TextAnchor,
} from '@/comments/anchor';
import {
  loadCommentThreads,
  saveCommentThreads,
} from '@/comments/commentStorage';
import { askCommentAi, requestCommentEdits } from '@/comments/commentAi';
import {
  applyReviewEdits,
  buildReview,
  type CommentReview,
  type ReviewSkip,
} from '@/comments/review';
import { generateShortId } from '@/utils/idGenerator';
import { isExternalPath } from '@/utils/isExternalPath';

export type CommentFilter = 'all' | 'pending' | 'resolved' | 'unanchored';

export interface CommentRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CommentDraft {
  docPath: string;
  anchor: TextAnchor;
  rect: CommentRect;
}

export interface CommentCardState {
  kind: 'new' | 'thread';
  threadId?: string;
  rect: CommentRect;
}

interface CommentStoreState {
  threadsByPath: Record<string, CommentThread[]>;
  loadedPaths: Record<string, boolean>;
  panelOpen: boolean;
  filter: CommentFilter;
  selectedThreadId: string | null;
  hoveredThreadIds: string[];
  draft: CommentDraft | null;
  card: CommentCardState | null;
  relinkTargetId: string | null;
  revealRequest: { threadId: string; tick: number } | null;
  aiBusyThreads: Record<string, boolean>;
  aiErrorByThread: Record<string, string>;
  review: CommentReview | null;
  reviewBusy: boolean;
  reviewApplying: boolean;
  reviewError: string | null;

  ensureLoaded: (docPath: string) => Promise<void>;
  resetForVault: () => void;
  setPanelOpen: (open: boolean) => void;
  togglePanel: () => void;
  setFilter: (filter: CommentFilter) => void;
  selectThread: (threadId: string | null) => void;
  setHoveredThreadIds: (ids: string[]) => void;
  setDraft: (draft: CommentDraft | null) => void;
  openCardNew: () => void;
  openCardThread: (threadId: string, rect: CommentRect) => void;
  closeCard: () => void;
  startRelink: (threadId: string) => void;
  cancelRelink: () => void;
  requestReveal: (threadId: string) => void;
  createThread: (input: {
    docPath: string;
    anchor: TextAnchor;
    text: string;
    status?: CommentStatus;
  }) => Promise<string | null>;
  addReply: (threadId: string, text: string) => Promise<void>;
  setThreadStatus: (threadId: string, status: CommentStatus) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  relinkThread: (threadId: string, anchor: TextAnchor) => Promise<void>;
  relocateDocument: (docPath: string, text: string) => void;
  askAi: (threadId: string, question: string) => Promise<void>;
  generateSuggestions: (
    docPath: string,
    threadIds: string[],
    content: string,
  ) => Promise<void>;
  toggleReviewItem: (itemId: string) => void;
  setReviewApplyResolved: (value: boolean) => void;
  closeReview: () => void;
  applyReviewSelection: () => Promise<void>;

  // In-memory lifecycle mirrors (disk lifecycle lives in commentStorage).
  renameDocument: (oldPath: string, newPath: string) => void;
  forgetDocument: (docPath: string) => void;
  forgetDocumentsUnder: (dirPath: string) => void;
}

// ── Persistence scheduling ──────────────────────────────────────────────────

let vaultEpoch = 0;
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const saveChains = new Map<string, Promise<void>>();
const loadPromises = new Map<string, Promise<void>>();

function persistNow(docPath: string) {
  const external = isExternalPath(docPath);
  const epoch = vaultEpoch;
  const threads = useCommentStore.getState().threadsByPath[docPath] ?? [];
  const prev = saveChains.get(docPath) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      // External comment files are independent of the active vault.
      if (!external && epoch !== vaultEpoch) return;
      await saveCommentThreads(docPath, threads);
    })
    .catch((err) => {
      console.warn('[CommentStore] failed to save comments:', err);
    });
  saveChains.set(docPath, next);
  void next.finally(() => {
    if (saveChains.get(docPath) === next) saveChains.delete(docPath);
  });
}

function persistSoon(docPath: string) {
  const existing = saveTimers.get(docPath);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    saveTimers.delete(docPath);
    persistNow(docPath);
  }, 350);
  saveTimers.set(docPath, timer);
}

function findThread(
  state: Pick<CommentStoreState, 'threadsByPath'>,
  threadId: string,
): { docPath: string; thread: CommentThread } | null {
  for (const [docPath, threads] of Object.entries(state.threadsByPath)) {
    const thread = threads.find((t) => t.id === threadId);
    if (thread) return { docPath, thread };
  }
  return null;
}

function updateThreadInPath(
  state: CommentStoreState,
  docPath: string,
  threadId: string,
  updater: (thread: CommentThread) => CommentThread,
): Record<string, CommentThread[]> | null {
  const threads = state.threadsByPath[docPath];
  if (!threads) return null;
  let changed = false;
  const next = threads.map((t) => {
    if (t.id !== threadId) return t;
    const updated = updater(t);
    if (updated !== t) changed = true;
    return updated;
  });
  if (!changed) return null;
  return { ...state.threadsByPath, [docPath]: next };
}

export const useCommentStore = create<CommentStoreState>((set, get) => ({
  threadsByPath: {},
  loadedPaths: {},
  panelOpen: false,
  filter: 'all',
  selectedThreadId: null,
  hoveredThreadIds: [],
  draft: null,
  card: null,
  relinkTargetId: null,
  revealRequest: null,
  aiBusyThreads: {},
  aiErrorByThread: {},
  review: null,
  reviewBusy: false,
  reviewApplying: false,
  reviewError: null,

  ensureLoaded: async (docPath) => {
    if (!docPath) return;
    const state = get();
    if (state.loadedPaths[docPath]) return;
    const inFlight = loadPromises.get(docPath);
    if (inFlight) return inFlight;
    const external = isExternalPath(docPath);
    const epoch = vaultEpoch;
    const task = (async () => {
      try {
        const loaded = await loadCommentThreads(docPath);
        if (!external && epoch !== vaultEpoch) return;
        set((current) => {
          if (current.loadedPaths[docPath]) return current;
          const existing = current.threadsByPath[docPath];
          // Preserve any threads created while the file was loading.
          const merged = existing
            ? [
                ...existing,
                ...loaded.filter((t) => !existing.some((e) => e.id === t.id)),
              ]
            : loaded;
          return {
            threadsByPath: { ...current.threadsByPath, [docPath]: merged },
            loadedPaths: { ...current.loadedPaths, [docPath]: true },
          };
        });
      } catch (err) {
        console.warn('[CommentStore] failed to load comments:', err);
        if (external || epoch === vaultEpoch) {
          set((current) => ({
            threadsByPath: { ...current.threadsByPath, [docPath]: current.threadsByPath[docPath] ?? [] },
            loadedPaths: { ...current.loadedPaths, [docPath]: true },
          }));
        }
      }
    })();
    loadPromises.set(docPath, task);
    void task
      .finally(() => {
        if (loadPromises.get(docPath) === task) loadPromises.delete(docPath);
      })
      .catch(() => {});
    return task;
  },

  resetForVault: () => {
    vaultEpoch++;
    // External tabs survive vault switches, and so must their comments and
    // pending saves. Only vault-relative documents belong to the outgoing
    // vault.
    for (const [docPath, timer] of [...saveTimers]) {
      if (isExternalPath(docPath)) continue;
      clearTimeout(timer);
      saveTimers.delete(docPath);
      saveChains.delete(docPath);
    }
    for (const docPath of [...loadPromises.keys()]) {
      if (!isExternalPath(docPath)) loadPromises.delete(docPath);
    }
    set((state) => {
      const threadsByPath: Record<string, CommentThread[]> = {};
      const loadedPaths: Record<string, boolean> = {};
      for (const [p, threads] of Object.entries(state.threadsByPath)) {
        if (isExternalPath(p)) threadsByPath[p] = threads;
      }
      for (const [p, loaded] of Object.entries(state.loadedPaths)) {
        if (loaded && isExternalPath(p)) loadedPaths[p] = true;
      }
      return {
        threadsByPath,
        loadedPaths,
        panelOpen: false,
        filter: 'all',
        selectedThreadId: null,
        hoveredThreadIds: [],
        draft: null,
        card: null,
        relinkTargetId: null,
        revealRequest: null,
        aiBusyThreads: {},
        aiErrorByThread: {},
        review: null,
        reviewBusy: false,
        reviewApplying: false,
        reviewError: null,
      };
    });
  },

  setPanelOpen: (open) => {
    set((state) => ({
      panelOpen: open,
      // Only one surface at a time: opening the docked panel retires the
      // floating card; a pending selection draft moves into the panel.
      card: open ? null : state.card,
    }));
  },

  togglePanel: () => {
    set((state) => ({
      panelOpen: !state.panelOpen,
      card: !state.panelOpen ? null : state.card,
    }));
  },

  setFilter: (filter) => set({ filter }),

  selectThread: (threadId) => set({ selectedThreadId: threadId }),

  setHoveredThreadIds: (ids) => {
    const current = get().hoveredThreadIds;
    const same =
      current.length === ids.length && current.every((id, i) => id === ids[i]);
    if (!same) set({ hoveredThreadIds: ids });
  },

  setDraft: (draft) => {
    set((state) => ({
      draft,
      // A new selection retires any old floating card; the caller opens a
      // new card explicitly when the toolbar action commits.
      card: draft ? null : state.card,
    }));
  },

  openCardNew: () => {
    const { draft } = get();
    if (!draft) return;
    set({ card: { kind: 'new', rect: draft.rect } });
  },

  openCardThread: (threadId, rect) => {
    set({
      card: { kind: 'thread', threadId, rect },
      draft: null,
      selectedThreadId: threadId,
    });
  },

  closeCard: () => {
    set((state) => ({
      card: null,
      draft: state.card?.kind === 'new' ? null : state.draft,
    }));
  },

  startRelink: (threadId) => {
    set({
      relinkTargetId: threadId,
      selectedThreadId: threadId,
      card: null,
      draft: null,
    });
  },

  cancelRelink: () => set({ relinkTargetId: null, draft: null }),

  requestReveal: (threadId) => {
    set((state) => ({
      selectedThreadId: threadId,
      revealRequest: {
        threadId,
        tick: (state.revealRequest?.tick ?? 0) + 1,
      },
    }));
  },

  createThread: async ({ docPath, anchor, text, status }) => {
    const body = text.trim();
    if (!docPath || !anchor.quote.trim() || !body) return null;
    await get().ensureLoaded(docPath);
    const thread = createCommentThread({
      id: generateShortId(),
      documentPath: docPath,
      anchor,
      status: status ?? 'normal',
    });
    thread.replies = [
      {
        id: generateShortId(),
        author: 'user',
        text: body,
        createdAt: thread.createdAt,
      },
    ];
    set((state) => ({
      threadsByPath: {
        ...state.threadsByPath,
        [docPath]: [...(state.threadsByPath[docPath] ?? []), thread],
      },
      loadedPaths: { ...state.loadedPaths, [docPath]: true },
      selectedThreadId: thread.id,
      draft: null,
      card: null,
    }));
    persistNow(docPath);
    return thread.id;
  },

  addReply: async (threadId, text) => {
    const body = text.trim();
    if (!body) return;
    const found = findThread(get(), threadId);
    if (!found) return;
    const reply: CommentReply = {
      id: generateShortId(),
      author: 'user',
      text: body,
      createdAt: Date.now(),
    };
    set((state) => {
      const next = updateThreadInPath(state, found.docPath, threadId, (t) => ({
        ...t,
        replies: [...t.replies, reply],
        updatedAt: reply.createdAt,
      }));
      return next ? { threadsByPath: next } : state;
    });
    persistNow(found.docPath);
  },

  setThreadStatus: async (threadId, status) => {
    const found = findThread(get(), threadId);
    if (!found) return;
    set((state) => {
      const next = updateThreadInPath(state, found.docPath, threadId, (t) =>
        t.status === status ? t : { ...t, status, updatedAt: Date.now() },
      );
      return next ? { threadsByPath: next } : state;
    });
    persistNow(found.docPath);
  },

  deleteThread: async (threadId) => {
    const found = findThread(get(), threadId);
    if (!found) return;
    set((state) => ({
      threadsByPath: {
        ...state.threadsByPath,
        [found.docPath]: (state.threadsByPath[found.docPath] ?? []).filter(
          (t) => t.id !== threadId,
        ),
      },
      selectedThreadId:
        state.selectedThreadId === threadId ? null : state.selectedThreadId,
      hoveredThreadIds: state.hoveredThreadIds.filter((id) => id !== threadId),
      relinkTargetId:
        state.relinkTargetId === threadId ? null : state.relinkTargetId,
      card:
        state.card?.kind === 'thread' && state.card.threadId === threadId
          ? null
          : state.card,
    }));
    persistNow(found.docPath);
  },

  relinkThread: async (threadId, anchor) => {
    const found = findThread(get(), threadId);
    if (!found || !anchor.quote.trim()) return;
    const located = {
      start: anchor.start,
      end: anchor.end,
      text: anchor.quote,
    };
    set((state) => {
      const next = updateThreadInPath(state, found.docPath, threadId, (t) => ({
        ...t,
        anchor: { ...anchor },
        manual: true,
        located,
        locateState: anchor.quote === t.originalQuote ? 'anchored' : 'modified',
        updatedAt: Date.now(),
      }));
      return next
        ? {
            threadsByPath: next,
            relinkTargetId: null,
            draft: null,
            selectedThreadId: threadId,
            revealRequest: {
              threadId,
              tick: (state.revealRequest?.tick ?? 0) + 1,
            },
          }
        : state;
    });
    persistNow(found.docPath);
  },

  relocateDocument: (docPath, text) => {
    const state = get();
    const threads = state.threadsByPath[docPath];
    if (!threads || threads.length === 0) return;
    const result = relocateThreads(text, threads);
    if (!result.changed) return;
    set({
      threadsByPath: { ...state.threadsByPath, [docPath]: result.threads },
    });
    persistSoon(docPath);
  },

  askAi: async (threadId, question) => {
    const q = question.trim();
    const found = findThread(get(), threadId);
    if (!found || !q) return;
    set((state) => ({
      aiBusyThreads: { ...state.aiBusyThreads, [threadId]: true },
      aiErrorByThread: { ...state.aiErrorByThread, [threadId]: '' },
    }));
    try {
      const answer = await askCommentAi(found.thread, q);
      const latest = findThread(get(), threadId);
      if (latest && answer.trim()) {
        const reply: CommentReply = {
          id: generateShortId(),
          author: 'ai',
          text: answer.trim(),
          createdAt: Date.now(),
        };
        set((state) => {
          const next = updateThreadInPath(state, latest.docPath, threadId, (t) => ({
            ...t,
            replies: [...t.replies, reply],
            updatedAt: reply.createdAt,
          }));
          return next ? { threadsByPath: next } : state;
        });
        persistNow(latest.docPath);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => ({
        aiErrorByThread: { ...state.aiErrorByThread, [threadId]: message },
      }));
    } finally {
      set((state) => ({
        aiBusyThreads: { ...state.aiBusyThreads, [threadId]: false },
      }));
    }
  },

  generateSuggestions: async (docPath, threadIds, content) => {
    await get().ensureLoaded(docPath);
    const all = get().threadsByPath[docPath] ?? [];
    const requested = threadIds
      .map((id) => all.find((t) => t.id === id))
      .filter((t): t is CommentThread => !!t);
    if (requested.length === 0) {
      set({ reviewError: '没有可处理的目标评论' });
      return;
    }
    const skipped: ReviewSkip[] = requested
      .filter((t) => t.locateState === 'unanchored')
      .map((t) => ({
        threadId: t.id,
        quote: t.anchor.quote || t.originalQuote,
        reason: '评论未定位，已跳过自动修改，请先重新关联正文',
      }));
    const eligible = requested.filter((t) => t.locateState !== 'unanchored');
    if (eligible.length === 0) {
      set({
        review: buildReview({
          docPath,
          baseContent: content,
          mode: 'single',
          threads: [],
          rawEdits: [],
          skipped,
        }),
        reviewError: '所选评论均未定位，无法生成修改建议',
      });
      return;
    }
    set({ reviewBusy: true, reviewError: '' });
    try {
      const rawEdits = await requestCommentEdits(content, eligible);
      const review = buildReview({
        docPath,
        baseContent: content,
        mode: threadIds.length === 1 ? 'single' : 'batch',
        threads: eligible,
        rawEdits,
        skipped,
      });
      if (review.items.length === 0) {
        review.error = 'AI 未返回可应用的修改建议';
      }
      set({ review, reviewError: '' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ reviewError: message });
    } finally {
      set({ reviewBusy: false });
    }
  },

  toggleReviewItem: (itemId) => {
    set((state) => {
      const review = state.review;
      if (!review) return state;
      return {
        review: {
          ...review,
          error: undefined,
          items: review.items.map((item) => {
            if (item.id !== itemId) return item;
            if (item.status === 'missing' || item.status === 'conflict') return item;
            return { ...item, selected: !item.selected, error: undefined };
          }),
        },
      };
    });
  },

  setReviewApplyResolved: (value) => {
    set((state) =>
      state.review
        ? { review: { ...state.review, applyResolved: value } }
        : state,
    );
  },

  closeReview: () => set({ review: null, reviewError: '' }),

  applyReviewSelection: async () => {
    const review = get().review;
    if (!review || get().reviewApplying) return;
    set({ reviewApplying: true, reviewError: '' });
    try {
      const { useEditorStore } = await import('@/store/editorStore');
      const tab = useEditorStore.getState().tabs.find((t) => t.path === review.docPath);
      if (!tab) {
        set((state) =>
          state.review
            ? { review: { ...state.review, error: '未找到打开的文档，无法应用修改' } }
            : state,
        );
        return;
      }
      const result = applyReviewEdits(review, tab.content);
      if (!result.ok) {
        set((state) => {
          if (!state.review) return state;
          const errorByItem = new Map(result.errors.map((e) => [e.itemId, e.reason]));
          return {
            review: {
              ...state.review,
              error: result.reviewError,
              items: state.review.items.map((item) => ({
                ...item,
                error: errorByItem.get(item.id),
              })),
            },
          };
        });
        return;
      }
      const nextContent = result.content ?? tab.content;
      useEditorStore.getState().updateTabContent(tab.id, nextContent);
      try {
        const { saveFile } = await import('@/services/editorIoService');
        await saveFile(tab.id, { commitPendingEdit: false });
      } catch (err) {
        console.warn('[CommentStore] failed to save applied suggestions:', err);
      }
      const resolvedIds = new Set(result.resolvedThreadIds);
      if (resolvedIds.size > 0) {
        set((state) => {
          const threads = state.threadsByPath[review.docPath];
          if (!threads) return state;
          const now = Date.now();
          const next = threads.map((t) =>
            resolvedIds.has(t.id)
              ? { ...t, status: 'resolved' as CommentStatus, updatedAt: now }
              : t,
          );
          return {
            threadsByPath: { ...state.threadsByPath, [review.docPath]: next },
          };
        });
        persistNow(review.docPath);
      }
      set({ review: null, reviewError: '' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) =>
        state.review
          ? { review: { ...state.review, error: message } }
          : state,
      );
    } finally {
      set({ reviewApplying: false });
    }
  },

  renameDocument: (oldPath, newPath) => {
    if (!oldPath || !newPath || oldPath === newPath) return;
    set((state) => {
      const threadsByPath: Record<string, CommentThread[]> = {};
      const loadedPaths: Record<string, boolean> = {};
      const remap = (p: string): string => {
        if (p === oldPath) return newPath;
        if (p.startsWith(`${oldPath}/`)) return `${newPath}${p.slice(oldPath.length)}`;
        return p;
      };
      for (const [p, threads] of Object.entries(state.threadsByPath)) {
        const np = remap(p);
        threadsByPath[np] = threads.map((t) => ({ ...t, documentPath: np }));
        if (state.loadedPaths[p]) loadedPaths[np] = true;
      }
      for (const [p, loaded] of Object.entries(state.loadedPaths)) {
        if (loaded && !(remap(p) in loadedPaths)) loadedPaths[remap(p)] = true;
      }
      // Drop stale timer for the old path; disk migration already carries it.
      const oldTimer = saveTimers.get(oldPath);
      if (oldTimer) {
        clearTimeout(oldTimer);
        saveTimers.delete(oldPath);
      }
      return {
        threadsByPath,
        loadedPaths,
        draft:
          state.draft && remap(state.draft.docPath) !== state.draft.docPath
            ? { ...state.draft, docPath: remap(state.draft.docPath) }
            : state.draft,
        review:
          state.review && remap(state.review.docPath) !== state.review.docPath
            ? { ...state.review, docPath: remap(state.review.docPath) }
            : state.review,
      };
    });
  },

  forgetDocument: (docPath) => {
    set((state) => {
      const threadsByPath = { ...state.threadsByPath };
      const loadedPaths = { ...state.loadedPaths };
      const removedIds = new Set(
        (threadsByPath[docPath] ?? []).map((t) => t.id),
      );
      delete threadsByPath[docPath];
      delete loadedPaths[docPath];
      const selectedRemoved =
        state.selectedThreadId !== null && removedIds.has(state.selectedThreadId);
      const reviewRemoved = state.review?.docPath === docPath;
      return {
        threadsByPath,
        loadedPaths,
        selectedThreadId: selectedRemoved ? null : state.selectedThreadId,
        hoveredThreadIds: state.hoveredThreadIds.filter((id) => !removedIds.has(id)),
        draft:
          state.draft?.docPath === docPath ? null : state.draft,
        card:
          state.card?.kind === 'thread' &&
          state.card.threadId &&
          removedIds.has(state.card.threadId)
            ? null
            : state.card,
        review: reviewRemoved ? null : state.review,
      };
    });
  },

  forgetDocumentsUnder: (dirPath) => {
    set((state) => {
      const matches = (p: string) => p === dirPath || p.startsWith(`${dirPath}/`);
      const threadsByPath: Record<string, CommentThread[]> = {};
      const loadedPaths: Record<string, boolean> = {};
      const removedIds = new Set<string>();
      for (const [p, threads] of Object.entries(state.threadsByPath)) {
        if (matches(p)) {
          for (const t of threads) removedIds.add(t.id);
        } else {
          threadsByPath[p] = threads;
        }
      }
      for (const [p, loaded] of Object.entries(state.loadedPaths)) {
        if (loaded && !matches(p)) loadedPaths[p] = true;
      }
      const selectedRemoved =
        state.selectedThreadId !== null && removedIds.has(state.selectedThreadId);
      return {
        threadsByPath,
        loadedPaths,
        selectedThreadId: selectedRemoved ? null : state.selectedThreadId,
        hoveredThreadIds: state.hoveredThreadIds.filter((id) => !removedIds.has(id)),
        draft: state.draft && matches(state.draft.docPath) ? null : state.draft,
        card:
          state.card?.kind === 'thread' &&
          state.card.threadId &&
          removedIds.has(state.card.threadId)
            ? null
            : state.card,
        review:
          state.review && matches(state.review.docPath) ? null : state.review,
      };
    });
  },
}));

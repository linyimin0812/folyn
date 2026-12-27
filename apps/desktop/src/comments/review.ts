/**
 * Review model for AI-generated comment edits.
 *
 * Suggestions are validated against a base snapshot of the document before
 * the user sees them. Nothing writes to the document until the user applies
 * a non-empty selection, and application re-verifies that the document still
 * matches the snapshot.
 */

import type { CommentThread } from './anchor';

export type ReviewScope = 'selection' | 'related';
export type ReviewItemStatus = 'ok' | 'conflict' | 'missing' | 'applied';

export interface ReviewEdit {
  id: string;
  threadId: string;
  find: string;
  replace: string;
  label?: string;
  explanation?: string;
  scope: ReviewScope;
  defaultSelected: boolean;
  selected: boolean;
  start: number;
  end: number;
  status: ReviewItemStatus;
  reason?: string;
  conflictWith?: string[];
  error?: string;
}

export interface ReviewSkip {
  threadId?: string;
  quote?: string;
  reason: string;
}

export interface CommentReview {
  id: string;
  docPath: string;
  baseContent: string;
  mode: 'single' | 'batch';
  createdAt: number;
  items: ReviewEdit[];
  skipped: ReviewSkip[];
  applyResolved: boolean;
  error?: string;
}

export interface RawAiEdit {
  threadId?: unknown;
  find?: unknown;
  replace?: unknown;
  scope?: unknown;
  label?: unknown;
  explanation?: unknown;
}

function findOccurrences(content: string, find: string): number[] {
  const result: number[] = [];
  if (!find) return result;
  let idx = content.indexOf(find);
  while (idx !== -1) {
    result.push(idx);
    idx = content.indexOf(find, idx + 1);
    if (result.length > 50) break;
  }
  return result;
}

function inferScope(thread: CommentThread, find: string): ReviewScope {
  const quote = (thread.anchor.quote || thread.originalQuote || '').trim();
  const f = find.trim();
  if (quote && f && (f === quote || quote.includes(f))) return 'selection';
  return 'related';
}

let editCounter = 0;

/**
 * Validate raw AI edits and build review items.
 * `threadIds` is the set the user requested; threads without edits get a
 * visible skip reason.
 */
export function buildReview(
  input: {
    docPath: string;
    baseContent: string;
    mode: 'single' | 'batch';
    threads: CommentThread[];
    rawEdits: unknown[];
    skipped?: ReviewSkip[];
    now?: number;
  },
): CommentReview {
  const byId = new Map(input.threads.map((t) => [t.id, t]));
  const items: ReviewEdit[] = [];
  const threadsWithEdits = new Set<string>();
  const raw = Array.isArray(input.rawEdits) ? (input.rawEdits as RawAiEdit[]) : [];

  for (const candidate of raw) {
    if (!candidate || typeof candidate !== 'object') continue;
    const threadId = typeof candidate.threadId === 'string' ? candidate.threadId : '';
    const thread = byId.get(threadId);
    if (!thread) continue;
    if (typeof candidate.find !== 'string' || typeof candidate.replace !== 'string') continue;
    if (candidate.find.length === 0) continue;
    const find = candidate.find;
    const replace = candidate.replace;
    const scope: ReviewScope =
      candidate.scope === 'selection' || candidate.scope === 'related'
        ? candidate.scope
        : inferScope(thread, find);
    const positions = findOccurrences(input.baseContent, find);
    let status: ReviewItemStatus = 'ok';
    let reason: string | undefined;
    let start = -1;
    let end = -1;
    if (positions.length === 0) {
      status = 'missing';
      reason = '当前正文中找不到该片段，可能已被修改';
    } else if (positions.length > 1) {
      status = 'conflict';
      reason = '该片段在正文中出现多次，无法确定修改位置';
    } else {
      start = positions[0];
      end = start + find.length;
    }
    const defaultSelected = scope === 'selection';
    items.push({
      id: `rev-item-${++editCounter}`,
      threadId,
      find,
      replace,
      ...(typeof candidate.label === 'string' ? { label: candidate.label } : {}),
      ...(typeof candidate.explanation === 'string'
        ? { explanation: candidate.explanation }
        : {}),
      scope,
      defaultSelected,
      selected: status === 'ok' && defaultSelected,
      start,
      end,
      status,
      ...(reason ? { reason } : {}),
    });
    threadsWithEdits.add(threadId);
  }

  // Flag overlapping source spans (unique-find items only). Overlaps remain
  // selectable; application refuses a selected overlapping combination with
  // a concrete reason so the user can pick one.
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      if (a.status !== 'ok' || b.status !== 'ok') continue;
      if (a.start < b.end && b.start < a.end) {
        a.conflictWith = [...(a.conflictWith ?? []), b.id];
        b.conflictWith = [...(b.conflictWith ?? []), a.id];
      }
    }
  }

  const skipped: ReviewSkip[] = [...(input.skipped ?? [])];
  for (const thread of input.threads) {
    if (!threadsWithEdits.has(thread.id)) {
      skipped.push({
        threadId: thread.id,
        quote: thread.anchor.quote || thread.originalQuote,
        reason: 'AI 未生成可应用的修改建议',
      });
    }
  }

  return {
    id: `rev-${input.now ?? Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    docPath: input.docPath,
    baseContent: input.baseContent,
    mode: input.mode,
    createdAt: input.now ?? Date.now(),
    items,
    skipped,
    applyResolved: false,
  };
}

export interface ApplyReviewResult {
  ok: boolean;
  content?: string;
  appliedItemIds: string[];
  resolvedThreadIds: string[];
  errors: Array<{ itemId: string; reason: string }>;
  reviewError?: string;
}

/**
 * Apply selected edits against the current document content.
 * - stale base content => nothing applied
 * - overlapping selected items => nothing applied (user must choose one)
 * - missing/conflict items => nothing applied with per-item reasons
 * - unselected items never touch the document or comment state
 */
export function applyReviewEdits(
  review: CommentReview,
  currentContent: string,
): ApplyReviewResult {
  if (currentContent !== review.baseContent) {
    return {
      ok: false,
      appliedItemIds: [],
      resolvedThreadIds: [],
      errors: [],
      reviewError: '正文已变更，旧建议可能覆盖新内容，请重新生成建议',
    };
  }
  const selected = review.items.filter((item) => item.selected);
  if (selected.length === 0) {
    return {
      ok: false,
      appliedItemIds: [],
      resolvedThreadIds: [],
      errors: [],
      reviewError: '请选择至少一项修改',
    };
  }
  const errors: Array<{ itemId: string; reason: string }> = [];
  for (const item of selected) {
    if (item.status === 'missing') {
      errors.push({ itemId: item.id, reason: item.reason ?? '当前正文中找不到该片段' });
    } else if (item.status === 'conflict') {
      errors.push({ itemId: item.id, reason: item.reason ?? '无法确定修改位置' });
    } else if (item.start < 0 || item.end < item.start) {
      errors.push({ itemId: item.id, reason: '修改位置无效' });
    } else if (currentContent.slice(item.start, item.end) !== item.find) {
      errors.push({ itemId: item.id, reason: '正文段落已变更，请重新生成建议' });
    }
  }
  for (let i = 0; i < selected.length; i++) {
    for (let j = i + 1; j < selected.length; j++) {
      const a = selected[i];
      const b = selected[j];
      if (a.start < 0 || b.start < 0) continue;
      if (a.start < b.end && b.start < a.end) {
        errors.push({ itemId: a.id, reason: '与另一条已选修改范围重叠，请只选择其中一项' });
        errors.push({ itemId: b.id, reason: '与另一条已选修改范围重叠，请只选择其中一项' });
      }
    }
  }
  if (errors.length > 0) {
    const unique = errors.filter(
      (e, i) => errors.findIndex((o) => o.itemId === e.itemId && o.reason === e.reason) === i,
    );
    return {
      ok: false,
      appliedItemIds: [],
      resolvedThreadIds: [],
      errors: unique,
      reviewError: '所选修改组合无效，未应用任何改动',
    };
  }

  let content = currentContent;
  const applied: ReviewEdit[] = [];
  for (const item of selected.slice().sort((a, b) => b.start - a.start)) {
    content = content.slice(0, item.start) + item.replace + content.slice(item.end);
    applied.push(item);
  }
  const resolvedThreadIds = review.applyResolved
    ? Array.from(new Set(applied.map((item) => item.threadId)))
    : [];
  return {
    ok: true,
    content,
    appliedItemIds: applied.map((item) => item.id),
    resolvedThreadIds,
    errors: [],
  };
}

/**
 * Comment anchoring model.
 *
 * A thread stores two selectors:
 *  - `sourceAnchor`: the immutable creation-time selector (original quote +
 *    surrounding context). Used to restore a thread when the original text
 *    comes back (undo / version restore).
 *  - `anchor`: the last known current selector. Updated as the text moves or
 *    is reworded, so continuous edits can follow the selection.
 *
 * Clicking/processing state lives on the thread and is independent from
 * whether the anchor currently resolves.
 */

export type CommentStatus = 'normal' | 'pending' | 'resolved';
export type LocateState = 'anchored' | 'modified' | 'unanchored';
export type ReplyAuthor = 'user' | 'ai';

export interface TextAnchor {
  quote: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  heading?: string;
  /** Number of occurrences of `quote` in the document when this selector was
   * captured. Distinguishes a moved unique quote from a leftover occurrence
   * of a short quote that originally appeared in multiple places. */
  quoteCount?: number;
}

export interface LocatedRange {
  start: number;
  end: number;
  text: string;
}

export interface CommentReply {
  id: string;
  author: ReplyAuthor;
  text: string;
  createdAt: number;
}

export interface CommentThread {
  id: string;
  documentPath: string;
  originalQuote: string;
  sourceAnchor: TextAnchor;
  anchor: TextAnchor;
  manual: boolean;
  located: LocatedRange | null;
  locateState: LocateState;
  status: CommentStatus;
  replies: CommentReply[];
  createdAt: number;
  updatedAt: number;
}

export type LocateResult =
  | { state: 'anchored' | 'modified'; range: LocatedRange }
  | { state: 'unanchored'; range: null };

export const ANCHOR_CONTEXT_CHARS = 32;

/** Build a creation-time/current selector from a text range. */
export function buildTextAnchor(
  docText: string,
  start: number,
  end: number,
  heading?: string,
): TextAnchor {
  const s = Math.max(0, Math.min(start, docText.length));
  const e = Math.max(s, Math.min(end, docText.length));
  const quote = docText.slice(s, e);
  let quoteCount = 0;
  if (quote) {
    let at = docText.indexOf(quote);
    while (at !== -1 && quoteCount < 100) {
      quoteCount++;
      at = docText.indexOf(quote, at + 1);
    }
  }
  return {
    quote,
    prefix: docText.slice(Math.max(0, s - ANCHOR_CONTEXT_CHARS), s),
    suffix: docText.slice(e, Math.min(docText.length, e + ANCHOR_CONTEXT_CHARS)),
    start: s,
    end: e,
    quoteCount,
    ...(heading ? { heading } : {}),
  };
}

/**
 * Self-contained (no external references) so the exact same implementation can
 * be stringified into the sandboxed HTML preview bootstrap if ever needed.
 *
 * Resolution order:
 *  1. exact quote at the saved offsets,
 *  2. unique exact quote occurrence (context picks the unambiguous one),
 *  3. unique context-bracketed reworded range (prefix … suffix),
 *  4. otherwise unanchored.
 */
export function locateAnchorInText(text: string, anchor: TextAnchor): LocateResult {
  const doc = typeof text === 'string' ? text : '';
  const quote = (anchor && anchor.quote) || '';
  if (!quote) return { state: 'unanchored', range: null };
  const len = doc.length;
  const make = (start: number, end: number): LocateResult => ({
    state: 'anchored',
    range: { start, end, text: doc.slice(start, end) },
  });

  // 1. Saved offsets still hold the exact quote.
  if (
    typeof anchor.start === 'number' &&
    typeof anchor.end === 'number' &&
    anchor.start >= 0 &&
    anchor.end <= len &&
    anchor.end > anchor.start &&
    doc.slice(anchor.start, anchor.end) === quote
  ) {
    return make(anchor.start, anchor.end);
  }

  const prefix = anchor.prefix || '';
  const suffix = anchor.suffix || '';
  const contextMatches = (pos: number): boolean => {
    const end = pos + quote.length;
    if (prefix) {
      const pStart = pos - prefix.length;
      if (pStart < 0 || doc.slice(pStart, pos) !== prefix) return false;
    }
    if (suffix) {
      if (doc.slice(end, end + suffix.length) !== suffix) return false;
    }
    return true;
  };

  // 2. Exact quote search. A unique occurrence follows the text even when it
  // moved; multiple occurrences need context to disambiguate.
  const occurrences: number[] = [];
  let idx = doc.indexOf(quote);
  while (idx !== -1 && occurrences.length < 1000) {
    occurrences.push(idx);
    idx = doc.indexOf(quote, idx + 1);
  }
  if (occurrences.length > 0) {
    const contextual = occurrences.filter(contextMatches);
    if (contextual.length === 1) {
      return make(contextual[0], contextual[0] + quote.length);
    }
    // Multiple context-identical occurrences are genuinely ambiguous; leave
    // the thread unanchored rather than guessing.
    if (contextual.length > 1) return { state: 'unanchored', range: null };
  }

  // 3. Context-bracketed reworded range. Only prefix+suffix (or one side at
  // the document edge) uniquely bracketing a non-empty range counts as a
  // reliable rewrite; ambiguity stays unanchored for the user to re-link.
  const candidates: Array<{ start: number; end: number; text: string }> = [];
  const maxGap = Math.max(quote.length * 6, 200);
  try {
    if (prefix && suffix) {
      let p = doc.indexOf(prefix);
      while (p !== -1 && candidates.length < 200) {
        const start = p + prefix.length;
        const sPos = doc.indexOf(suffix, start);
        if (sPos !== -1) {
          const gap = sPos - start;
          if (gap > 0 && gap <= maxGap) {
            candidates.push({ start, end: sPos, text: doc.slice(start, sPos) });
          }
        }
        p = doc.indexOf(prefix, p + 1);
      }
    } else if (prefix && !suffix && anchor.end === doc.length) {
      // Selection ended at the document edge: prefix starts the rewritten tail.
      let p = doc.indexOf(prefix);
      while (p !== -1 && candidates.length < 200) {
        const start = p + prefix.length;
        if (start < len) {
          candidates.push({ start, end: len, text: doc.slice(start) });
        }
        p = doc.indexOf(prefix, p + 1);
      }
    } else if (!prefix && suffix && anchor.start === 0) {
      // Selection began at the document edge: suffix ends the rewritten head.
      let sPos = doc.indexOf(suffix);
      while (sPos !== -1 && candidates.length < 200) {
        if (sPos > 0) {
          candidates.push({ start: 0, end: sPos, text: doc.slice(0, sPos) });
        }
        sPos = doc.indexOf(suffix, sPos + 1);
      }
    }
  } catch {
    // Defensive: malformed selector behaves as unanchored.
  }

  const uniqueCandidates = candidates.filter(
    (c, i, all) => all.findIndex((o) => o.start === c.start && o.end === c.end) === i,
  );
  if (uniqueCandidates.length === 1) {
    const c = uniqueCandidates[0];
    if (c.text !== quote) {
      return { state: 'modified', range: { start: c.start, end: c.end, text: c.text } };
    }
  } else if (uniqueCandidates.length > 1) {
    // Choose only when one candidate's length is strictly closest to the
    // original quote; otherwise the ambiguity is not reliable.
    const byDistance = uniqueCandidates
      .slice()
      .sort(
        (a, b) =>
          Math.abs(a.text.length - quote.length) - Math.abs(b.text.length - quote.length),
      );
    const d0 = Math.abs(byDistance[0].text.length - quote.length);
    const d1 = Math.abs(byDistance[1].text.length - quote.length);
    if (d0 < d1) {
      const c = byDistance[0];
      if (c.text !== quote) {
        return { state: 'modified', range: { start: c.start, end: c.end, text: c.text } };
      }
    }
  }

  // Exact quote still exists (once) but no longer has its old context: accept
  // it as the moved text only after the context-bracket rewrite search failed
  // (otherwise a leftover sibling occurrence of the same short quote, e.g.
  // the related "7 天" when the selected "7 天" became "30 天", would be
  // mistaken for the selection).
  if (occurrences.length === 1) {
    const expectedCount =
      typeof anchor.quoteCount === 'number' ? anchor.quoteCount : 1;
    if (expectedCount <= 1) {
      return make(occurrences[0], occurrences[0] + quote.length);
    }
  }

  return { state: 'unanchored', range: null };
}

function sameAnchor(a: TextAnchor, b: TextAnchor): boolean {
  return (
    a.quote === b.quote &&
    a.prefix === b.prefix &&
    a.suffix === b.suffix &&
    a.start === b.start &&
    a.end === b.end &&
    (a.quoteCount ?? 0) === (b.quoteCount ?? 0) &&
    (a.heading ?? '') === (b.heading ?? '')
  );
}

export interface ResolvedThreadLocate {
  thread: CommentThread;
  changed: boolean;
}

/**
 * Re-resolve one thread against the current visible document text.
 *
 * Tries the current selector first, then (unless manually linked) the
 * immutable source selector so undo/restore can bring an unanchored thread
 * back. Manual links never fall back to the original selector.
 */
export function resolveThreadLocate(
  docText: string,
  thread: CommentThread,
): ResolvedThreadLocate {
  const candidates: TextAnchor[] = [thread.anchor];
  if (!thread.manual) candidates.push(thread.sourceAnchor);

  let chosen: { anchor: TextAnchor; result: Extract<LocateResult, { range: LocatedRange }> } | null = null;
  let fallbackModified: { anchor: TextAnchor; result: Extract<LocateResult, { range: LocatedRange }> } | null = null;
  for (const selector of candidates) {
    const result = locateAnchorInText(docText, selector);
    if (result.state === 'unanchored') continue;
    // An exact original quote restored beats a context-bracketed rewrite of
    // the current selector (undo / version restore).
    const restoredOriginal = !thread.manual && result.range.text === thread.originalQuote;
    if (restoredOriginal) {
      chosen = { anchor: selector, result };
      break;
    }
    if (result.state === 'anchored' && !chosen) {
      chosen = { anchor: selector, result };
    } else if (result.state === 'modified' && !fallbackModified) {
      fallbackModified = { anchor: selector, result };
    }
  }
  if (!chosen) chosen = fallbackModified;

  if (!chosen) {
    const unanchored: CommentThread = {
      ...thread,
      located: null,
      locateState: 'unanchored',
    };
    return {
      thread: unanchored,
      changed:
        thread.locateState !== 'unanchored' ||
        thread.located !== null,
    };
  }

  const { start, end, text } = chosen.result.range;
  const locateState: LocateState = text === thread.originalQuote ? 'anchored' : 'modified';
  const nextAnchor = buildTextAnchor(docText, start, end, chosen.anchor.heading);
  const nextThread: CommentThread = {
    ...thread,
    anchor: nextAnchor,
    located: { start, end, text },
    locateState,
  };
  const changed =
    thread.locateState !== locateState ||
    !thread.located ||
    thread.located.start !== start ||
    thread.located.end !== end ||
    thread.located.text !== text ||
    !sameAnchor(thread.anchor, nextAnchor);
  return { thread: nextThread, changed };
}

/** Re-resolve every thread for one document. */
export function relocateThreads(
  docText: string,
  threads: CommentThread[],
): { threads: CommentThread[]; changed: boolean } {
  let changed = false;
  const next = threads.map((thread) => {
    const result = resolveThreadLocate(docText, thread);
    if (result.changed) changed = true;
    return result.thread;
  });
  return { threads: next, changed };
}

/** Create a fresh thread from a selection. */
export function createCommentThread(input: {
  id: string;
  documentPath: string;
  anchor: TextAnchor;
  status?: CommentStatus;
  now?: number;
}): CommentThread {
  const now = input.now ?? Date.now();
  return {
    id: input.id,
    documentPath: input.documentPath,
    originalQuote: input.anchor.quote,
    sourceAnchor: { ...input.anchor },
    anchor: { ...input.anchor },
    manual: false,
    located: {
      start: input.anchor.start,
      end: input.anchor.end,
      text: input.anchor.quote,
    },
    locateState: 'anchored',
    status: input.status ?? 'normal',
    replies: [],
    createdAt: now,
    updatedAt: now,
  };
}

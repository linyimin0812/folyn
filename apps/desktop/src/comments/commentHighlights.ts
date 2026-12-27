/**
 * CSS Custom Highlight registration for Markdown preview comments.
 *
 * The preview DOM is React-managed; splitting text nodes / wrapping ranges
 * would fight reconciliation, so marks are painted with the browser's
 * Highlight API (same approach as previewFindMarks). One owner at a time —
 * parked preview panes must not clear the active pane's marks.
 */

export const COMMENT_HIGHLIGHT_KEYS = [
  'folyn-comment-normal',
  'folyn-comment-pending',
  'folyn-comment-active',
  'folyn-comment-draft',
] as const;

export interface CommentHighlightGroups {
  normal: Range[];
  pending: Range[];
  active: Range[];
  draft: Range[];
}

let highlightOwner: WeakRef<ParentNode> | null = null;

export function supportsCommentHighlights(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.highlights !== 'undefined' &&
    typeof Highlight !== 'undefined'
  );
}

function deleteKeys(): void {
  if (typeof CSS === 'undefined' || typeof CSS.highlights === 'undefined') return;
  for (const key of COMMENT_HIGHLIGHT_KEYS) CSS.highlights.delete(key);
}

export function clearPreviewCommentHighlights(root: ParentNode): void {
  if (highlightOwner) {
    const owner = highlightOwner.deref();
    if (owner && owner !== root) return;
  }
  highlightOwner = null;
  deleteKeys();
}

export function applyPreviewCommentHighlights(
  root: ParentNode,
  groups: CommentHighlightGroups,
): void {
  if (!supportsCommentHighlights()) return;
  deleteKeys();
  const mapping: Record<(typeof COMMENT_HIGHLIGHT_KEYS)[number], Range[]> = {
    'folyn-comment-normal': groups.normal,
    'folyn-comment-pending': groups.pending,
    'folyn-comment-active': groups.active,
    'folyn-comment-draft': groups.draft,
  };
  let any = false;
  for (const key of COMMENT_HIGHLIGHT_KEYS) {
    const ranges = mapping[key];
    if (ranges.length > 0) {
      CSS.highlights.set(key, new Highlight(...ranges));
      any = true;
    }
  }
  highlightOwner = any ? new WeakRef(root) : null;
}

const MIN_MEDIA_WIDTH = 40;

/**
 * Calculates a media width for a resize gesture without exceeding the
 * available container width. Rounded AFTER clamping: the clamp bound comes
 * from `getBoundingClientRect().width` and is fractional — rounding before
 * the clamp let the fractional bound leak into the persisted
 * `<!-- width=720.859375 -->` marker.
 */
export function getResizedMediaWidth(startWidth: number, deltaX: number, maxWidth: number): number {
  return Math.round(Math.min(maxWidth, Math.max(MIN_MEDIA_WIDTH, startWidth + deltaX)));
}

/** Returns the tightest width constraint from media's ancestor layout chain. */
export function getMaxMediaWidth(...ancestorWidths: number[]): number {
  return Math.min(...ancestorWidths);
}

/**
 * Regex for the non-standard `=WxH` image-size suffix that drag-resize writes
 * back into markdown (`![alt](url =166x)`). `W` and `H` are each optional
 * (e.g. `=166x` sets width only). A leading space is required so a URL that
 * legitimately contains `=166x` without a space is left alone.
 */
const IMG_SIZE_SUFFIX_RE = /(!\[[^\]]*\]\([^)\s]+)(?:\s+=\d*x\d*)?(\))/g;

/**
 * Strip the `=WxH` size suffix from every markdown image URL in `md`.
 *
 * remark-parse can't parse `![alt](url =166x)` — it fails the inline image
 * grammar (the ` =166x` is not a valid link title) and emits a literal text
 * node, so a drag-resized image vanishes from the preview. Stripping the
 * suffix before parsing lets remark-parse render a proper <img>. The width
 * is re-applied visually by ResizableMedia, which reads the un-stripped
 * source line via readSourceWidth().
 */
export function stripImageSize(md: string): string {
  return md.replace(IMG_SIZE_SUFFIX_RE, '$1$2');
}

// ponytail: regex read/write on the source line, no AST writeback. Image
// resize uses an HTML comment `<!-- width=N -->` placed right after `![alt](url)`
// so the source remains valid CommonMark — other markdown compilers ignore
// the comment and still render the image. Code fences keep `width=N` after
// the lang word (fence info-string allows arbitrary text).
// Widths are written as rounded integers, but the regexes below tolerate
// fractional values AND several markers on one line: a pre-fix bug rounded
// before clamping, so a wall-clamped drag wrote `<!-- width=720.859375 -->`
// that the integer-only strip regex then failed to remove — every resize
// appended another marker. readSourceWidth takes the LAST marker because
// with accumulation that is the most recent write.
// Ceiling: only matches when the comment sits immediately after `)` (img)
// or the width sits right after the lang word (fence). Upgrade to AST
// writeback only if a real author puts the marker elsewhere.
const IMG_COMMENT_WIDTH_RE = /(!\[[^\]]*\]\([^)\s]+\))(?:<!--\s*width=(\d+(?:\.\d+)?)\s*-->)?/;
const IMG_COMMENT_RE = /<!--\s*width=(\d+(?:\.\d+)?)\s*-->/g;
const FENCE_WIDTH_RE = /(```\w+)(?:\s+width=\d+)?/;
const FENCE_LINE_WIDTH_RE = /```(\w+)(?:\s+width=(\d+))?/;

export function applyImageSize(content: string, sourceLine: number, w: number | null): string {
  const lines = content.split('\n');
  const idx = sourceLine - 1;
  if (idx < 0 || idx >= lines.length) return content;
  const before = lines[idx];
  const stripped = before.replace(IMG_COMMENT_RE, '');
  // Round on write so a fractional width (e.g. a fractional clamp bound)
  // never lands in the source as a fractional marker.
  const next = w != null ? stripped.replace(IMG_COMMENT_WIDTH_RE, `$1<!-- width=${Math.round(w)} -->`) : stripped;
  if (next === before) return content;
  lines[idx] = next;
  return lines.join('\n');
}

export function applyFenceWidth(content: string, sourceLine: number, w: number | null): string {
  const lines = content.split('\n');
  const idx = sourceLine - 1;
  if (idx < 0 || idx >= lines.length) return content;
  const before = lines[idx];
  const stripped = before.replace(FENCE_WIDTH_RE, '$1');
  const next = w != null ? stripped.replace(FENCE_WIDTH_RE, `$1 width=${w}`) : stripped;
  if (next === before) return content;
  lines[idx] = next;
  return lines.join('\n');
}

/** Read the persisted width marker from the source line for an <img> or fence. */
export function readSourceWidth(kind: 'img' | 'fence', content: string | undefined, sourceLine: number | undefined): number | null {
  if (!content || sourceLine == null) return null;
  const line = content.split('\n')[sourceLine - 1];
  if (!line) return null;
  if (kind === 'img') {
    // Last marker on the line wins — see the module comment: polluted files
    // carry accumulated markers and the last is the most recent write.
    let width: number | null = null;
    for (const match of line.matchAll(IMG_COMMENT_RE)) width = Number(match[1]);
    return width;
  }
  const m = line.match(FENCE_LINE_WIDTH_RE);
  return m?.[2] ? Number(m[2]) : null;
}

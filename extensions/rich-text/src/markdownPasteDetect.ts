// ponytail: smart paste → generic Markdown source detection for the rich-text
// editor. Pure scoring heuristic (no remark parse — the full converter only
// runs after the user opts in). Runs on every plain-text paste, so it must be
// cheap and conservative: prose with stray `*` / `#` / underscores mid-sentence
// must NOT trigger the prompt.
//   Block-level constructs are strong signals — any ONE suffices.
//   Inline constructs are weak signals — ≥2 occurrences required.
// The whole text is scanned, not just the first line: a document may open
// with prose and continue with headings/lists further down.
// Frontmatter is detected separately so the converter can skip it while the
// keep-raw path preserves it verbatim.

/** Result of the paste-detection heuristic. */
export interface MarkdownPasteDetectResult {
  /** True when the text shows markdown structure (block signal or ≥2 inline signals). */
  markdownLike: boolean;
  /** True when the text begins with a YAML frontmatter block (`---` … `---`). */
  hasFrontmatter: boolean;
}

/** Character range of a YAML frontmatter block (always at the document start). */
export interface YamlFrontmatterRange {
  /** Offset of the opening `---` line's start (always 0). */
  start: number;
  /** Offset just past the closing `---`/`...` line (including its newline). */
  end: number;
}

// ── YAML frontmatter ───────────────────────────────────────────────────────

/**
 * Detect a YAML frontmatter block at the very start of the text: the first
 * line must be exactly `---`, a later line must be exactly `---` or `...`
 * (the YAML document-end marker), and nothing may precede the block.
 * Returns null when the text does not open with a closed frontmatter block.
 *
 * remark itself does not know frontmatter (no remark-frontmatter plugin),
 * so without stripping, `---\ntitle: x\n---` would parse as a thematic break
 * + setext heading. The converter strips this range before parsing instead.
 */
export function detectYamlFrontmatter(text: string): YamlFrontmatterRange | null {
  const lines = text.split('\n');
  if (lines.length < 2 || lines[0].trim() !== '---') return null;
  // `offset` tracks the char offset at the start of line `i` (lines[0] + its
  // newline already consumed).
  let offset = lines[0].length + 1;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '---' || trimmed === '...') {
      // End = just past the closing line's newline; when the closer is the
      // final line without a trailing newline, end at text length.
      const end = i + 1 < lines.length ? offset + line.length + 1 : text.length;
      return { start: 0, end };
    }
    offset += line.length + 1;
  }
  // No closing fence → just a lone `---` (a thematic break, not frontmatter).
  return null;
}

/**
 * Return the text with a leading YAML frontmatter block removed. The convert
 * path uses this (frontmatter carries no document body); the keep-raw path
 * inserts the original text verbatim and never calls this.
 */
export function stripYamlFrontmatter(text: string): string {
  const range = detectYamlFrontmatter(text);
  return range ? text.slice(range.end) : text;
}

// ── block-level signals ────────────────────────────────────────────────────
// All anchored at the start of a line with at most 3 leading spaces
// (CommonMark's indentation allowance for block constructs). A `#` or `-`
// mid-sentence therefore never matches.

// ATX heading: `#`..`######` followed by a space or end of line.
const ATX_HEADING = /^#{1,6}(?:\s|$)/;
// Opening code fence: ``` or ~~~ (informational string allowed after).
const CODE_FENCE = /^(```|~~~)/;
// List marker: `-`, `*`, `+`, or `1.`-`999999999.` / `1)`-style, followed by
// a space or end of line. `3.14` or `#123` (no space after the marker) does
// not match, so version numbers and issue refs stay prose.
const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
// Blockquote: `>` at line start (optional space after).
const BLOCKQUOTE = /^>/;
// Thematic break: 3+ of the same char (`-`/`*`/`_`), spaces allowed between
// (`\r` tolerated for CRLF clipboards).
const THEMATIC_BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t\r]*$/;
// Setext underline: a run of `=` directly below a non-blank line (H1
// underline). The `-` variant is already covered by the thematic-break
// signal, so only `=` needs its own check.
const SETEXT_UNDERLINE = /^=+[ \t\r]*$/;

// ── inline signals ─────────────────────────────────────────────────────────
// Flanking-aware enough that stray emphasis punctuation in prose does not
// match: an opening delimiter must be followed by non-whitespace (CommonMark
// left-flanking), and `_` must not sit inside a word (intraword underscores
// are literal, e.g. snake_case identifiers).

/** `**bold**` — opening `**` followed by non-space, closing preceded by non-space. */
const INLINE_BOLD = /\*\*\S(?:[^*\n]*\S)?\*\*/g;
/** `_em_` — underscore emphasis with intraword underscores excluded. */
const INLINE_EMPHASIS = /(?<![A-Za-z0-9_])_\S(?:[^_\n]*\S)?_(?![A-Za-z0-9_])/g;
/** `` `code` `` — a pair of backticks with non-empty content on one line. */
const INLINE_CODE = /`[^`\n]+`/g;
/** `[text](url)` — a markdown link with a non-empty URL. */
const INLINE_LINK = /\[[^\]\n]*\]\([^)\n]+\)/g;

/**
 * Scan the text line by line and report whether ANY block-level signal is
 * present. A fenced code block's OPENING fence is itself a signal (so its
 * interior never needs scanning — the function returns at the opener), and
 * a `#` or `-` mid-sentence can't match because every pattern is anchored
 * at the (≤3-space-indented) line start.
 */
function hasBlockSignal(text: string): boolean {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    // Up to 3 leading spaces of indentation are allowed before a construct.
    const trimmed = lines[i].replace(/^ {1,3}/, '');
    if (CODE_FENCE.test(trimmed)) return true;
    if (ATX_HEADING.test(trimmed)) return true;
    if (THEMATIC_BREAK.test(trimmed)) return true;
    if (BLOCKQUOTE.test(trimmed)) return true;
    if (LIST_MARKER.test(trimmed)) return true;
    // Setext underline needs a non-blank paragraph line directly above.
    if (
      SETEXT_UNDERLINE.test(trimmed) &&
      i > 0 &&
      lines[i - 1].trim() !== ''
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Count inline markdown signals across the whole text. Code spans are counted
 * first, then blanked out so emphasis markers INSIDE a code span (literal
 * there) don't double-count, and the remaining patterns are counted on the
 * stripped text.
 */
function countInlineSignals(text: string): number {
  const codeSpans = text.match(INLINE_CODE) ?? [];
  const withoutCode = codeSpans.length > 0 ? text.replace(INLINE_CODE, ' ') : text;
  const bold = withoutCode.match(INLINE_BOLD) ?? [];
  const emphasis = withoutCode.match(INLINE_EMPHASIS) ?? [];
  const links = withoutCode.match(INLINE_LINK) ?? [];
  return codeSpans.length + bold.length + emphasis.length + links.length;
}

/**
 * Decide whether a plain-text clipboard payload looks like Markdown source.
 * Detection rule (deliberately conservative — a false positive hijacks every
 * ordinary paste into a dialog):
 *   markdownLike = any block-level signal OR ≥2 inline signals.
 * Text whose only structure is a single `**bold**` or a lone link stays plain
 * prose for this heuristic (one inline signal is not enough).
 */
export function detectMarkdownPaste(text: string): MarkdownPasteDetectResult {
  if (!text || !text.trim()) {
    return { markdownLike: false, hasFrontmatter: false };
  }
  return {
    markdownLike: hasBlockSignal(text) || countInlineSignals(text) >= 2,
    hasFrontmatter: detectYamlFrontmatter(text) != null,
  };
}

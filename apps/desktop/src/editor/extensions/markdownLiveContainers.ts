import { syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';

/**
 * research/live-zoom-cursor-fix.md 追加六 — container-directive blocks for
 * the live view.
 *
 * remark-directive is a remark plugin, so `:::name … :::` lines are plain
 * Paragraph text in the Lezer tree — there is no node to decorate. This
 * scanner finds the document's container-directive BLOCKS with a full-doc
 * line scan (same order of work as MarkdownLiveTableExtension's readTables
 * iterate; no memo yet — cache by doc version if it ever shows in profiles)
 * so the live view can replace each block with the reading pipeline's
 * rendering, editable in place.
 *
 * Semantics follow micromark-extension-directive 3.0.2:
 * - open line: a name after the colons, then whitespace / `{` / `[` / end of
 *   line — trailing colons are rejected (`:::a:::`), and a space between the
 *   colons and the name (`::: note`) is not a directive;
 * - indent windows are relative to the ENCLOSING content column, matching
 *   micromark's "fences may be indented up to 3 spaces beyond the containing
 *   block's content column". The base B is the content column of the deepest
 *   enclosing ListItem / Blockquote the candidate line's indentation fits
 *   into (walking the line's ancestor chain; 0 at top level); a line
 *   indented below an ancestor's column is a lazy continuation, whose
 *   paragraph the fence interrupts — the fence then starts OUTSIDE that
 *   ancestor, like remark. An open fence is accepted iff
 *   B <= indent <= B + 3. A 4-space top-level fence stays indented code
 *   (immune through the skips below);
 * - close line: whitespace only, colon count ≥ the innermost open's count,
 *   indent within the INNERMOST OPEN's recorded base window — a `:::` line
 *   cannot close a `::::name` fence (it is content, like remark);
 * - nesting is a stack scan; only the OUTERMOST block is emitted (inner
 *   blocks are subsets, the outer widget covers them);
 * - a non-blank line dedented past an open container's base ends it and
 *   everything opened inside it (remark: the line lives in a shallower
 *   context, and directive containers never continue lazily), so a close
 *   fence on that level then closes a surviving OUTER container; an
 *   unclosed container RUNS TO THE PARENT'S END, like remark — at EOF the
 *   block ends at the document end, and a dedent that ends the outermost
 *   ends the block at the previous line's content end. Blank lines never
 *   close a container. The typing guard is the selection gate (a selected
 *   container stays editable source), not a drop;
 * - lines covered by FencedCode / CodeBlock / HTMLBlock / Table nodes are
 *   skipped — a literal `:::` inside a fenced code block is not a
 *   container. Ranges come from the same partial `syntaxTree(state)` the
 *   consumers iterate, so a partially parsed frame agrees across
 *   extensions (no ensureSyntaxTree / no waiting).
 *
 * Divergences from micromark that remain deliberate: the open-fence name
 * check is a regex (some corner lines remark rejects still open here —
 * harmless, the widget renders through the same remark pipeline, which
 * treats them as text); the base is the column after the list mark plus
 * its following whitespace run (CommonMark's content column for 0–4 spaces,
 * one space for 5+); and the open fence must be the first thing on its
 * line, so `> :::a` (a fence quoted inside a blockquote) stays editable
 * source instead of rendering live — fail-open, remark still renders its
 * own block in the reading view. The first two keep the emitted OUTER
 * block boundaries aligned with the containers remark actually builds.
 */
export interface ContainerDirectiveBlock { from: number; to: number; base: number }

const OPEN_LINE_RE = /^(\s*)(:{3,})([A-Za-z][-\w]*)/;
const CLOSE_LINE_RE = /^(\s*)(:{3,})\s*$/;
const LEADING_WS_RE = /^[ \t]*/;
const SKIPPED_NODES = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock', 'Table']);

interface OpenBlock { from: number; colons: number; base: number }

/**
 * The content column the candidate line's enclosing container block starts
 * at: the CommonMark content column of the innermost ListItem (after its
 * ListMark and the following whitespace run) or Blockquote (after its
 * QuoteMark and at most one space) on the line-start ancestor chain, 0 at
 * top level. micromark accepts fence indents up to 3 spaces beyond this
 * column.
 *
 * Ancestor bases only grow inward (a nested container starts at or beyond
 * its parent's content column), so walking outward and returning at the
 * FIRST ancestor whose column fits the indent yields the deepest context
 * the line genuinely belongs to. A line indented BELOW an ancestor's
 * column is a lazy paragraph continuation — remark lets the fence
 * interrupt it, so the fence starts OUTSIDE that ancestor (verified:
 * `- item\n:::c\n:::` and `> quote\n:::c\n:::` both build top-level
 * directives). The recorded base is that context's column, so the widget
 * strips exactly the container's own indentation.
 */
function enclosingContentBase(tree: ReturnType<typeof syntaxTree>, doc: Text, pos: number, indent: number): number {
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 1);
  while (node) {
    if (node.name === 'ListItem' || node.name === 'Blockquote') {
      const mark = node.getChild(node.name === 'ListItem' ? 'ListMark' : 'QuoteMark');
      if (mark) {
        const markLine = doc.lineAt(mark.from);
        const run = doc.sliceString(mark.to, markLine.to).match(/^[ \t]*/)?.[0].length ?? 0;
        // 0–4 spaces: content starts after them. 5+ (or a blockquote's
        // single optional space): one space past the mark (CommonMark).
        const spaces = node.name === 'Blockquote' ? Math.min(run, 1) : run >= 5 ? 1 : run;
        const base = mark.to - markLine.from + spaces;
        if (base <= indent) return base;
      }
    }
    node = node.parent;
  }
  return 0;
}

export function findContainerDirectiveBlocks(state: EditorState): ContainerDirectiveBlock[] {
  const doc = state.doc;
  const tree = syntaxTree(state);
  // Topmost nodes of the skipped kinds are pairwise disjoint and come out
  // of the pre-order iterate in document order; the sort is a cheap guard.
  const skips: Array<{ from: number; to: number }> = [];
  tree.iterate({
    enter(node) {
      if (SKIPPED_NODES.has(node.name)) {
        skips.push({ from: node.from, to: node.to });
        return false;
      }
    },
  });
  skips.sort((a, b) => a.from - b.from);

  const blocks: ContainerDirectiveBlock[] = [];
  const stack: OpenBlock[] = [];
  // Emit the OUTERMOST open container (inner opens are subsets of its
  // range) and drop the rest of the stack.
  const emitOutermost = (to: number) => {
    const outermost = stack.shift();
    if (outermost) blocks.push({ from: outermost.from, to, base: outermost.base });
    stack.length = 0;
  };
  let skip = 0;
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    while (skip < skips.length && skips[skip]!.to <= line.from) skip++;
    const covered = skip < skips.length && skips[skip]!.from < line.to;
    if (covered && !line.text.trim()) continue;
    const indent = LEADING_WS_RE.exec(line.text)![0].length;
    // A non-blank line dedented past an open container's base ends that
    // container and everything opened inside it — remark: the line lives in
    // a shallower context (directive containers never continue lazily), so
    // the INNER containers end first, and a close fence later on the line's
    // level then fits (and closes) a surviving OUTER container. Only when
    // the dedent ends the outermost does the emitted block end, at the
    // previous line's content end — remark runs an unclosed container to
    // the end of its parent. Covered (code/table/…) lines count too: a
    // block at a lower indent is outside the item; blank lines never close
    // anything.
    if (line.text.trim() && stack.length > 0) {
      while (stack.length > 1 && indent < stack[stack.length - 1]!.base) stack.pop();
      if (indent < stack[0]!.base) emitOutermost(line.from - 1);
    }
    if (covered) continue;

    const close = CLOSE_LINE_RE.exec(line.text);
    if (close && stack.length > 0) {
      const inner = stack[stack.length - 1]!;
      if (close[2]!.length >= inner.colons && indent >= inner.base && indent <= inner.base + 3) {
        const open = stack.pop()!;
        // Emit only when the stack empties — the outermost block.
        if (stack.length === 0) blocks.push({ from: open.from, to: line.to, base: open.base });
        continue;
      }
    }
    const open = OPEN_LINE_RE.exec(line.text);
    if (open) {
      // The name must be followed by whitespace, `{`, `[` or EOL.
      const afterName = line.text[open[0].length];
      if (afterName === undefined || /\s/.test(afterName) || afterName === '{' || afterName === '[') {
        const base = enclosingContentBase(tree, doc, line.from, indent);
        if (indent >= base && indent <= base + 3) {
          stack.push({ from: line.from, colons: open[2]!.length, base });
        }
      }
    }
  }
  // EOF: whatever is still open runs to the parent's end — the document end.
  if (stack.length > 0) emitOutermost(doc.length);
  return blocks;
}

/**
 * The container blocks the live view should render: those NOT intersecting
 * the selection (a selected container stays as editable source). Each
 * consumer computes it independently at its call site — same doc + same
 * selection necessarily yield the same result, no cross-extension
 * coordination field. The inclusive boundary formula matches
 * MarkdownLiveBlocksExtension's intersectsSelection so the widget and the
 * skip logic can never disagree.
 */
export function activeContainerBlocks(state: EditorState): ContainerDirectiveBlock[] {
  return findContainerDirectiveBlocks(state).filter(
    (block) => !state.selection.ranges.some((range) => range.from <= block.to && range.to >= block.from),
  );
}

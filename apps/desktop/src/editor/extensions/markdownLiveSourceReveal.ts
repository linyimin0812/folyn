import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { findContainerDirectiveBlocks } from './markdownLiveContainers';
import { findMathSegmentsInWindow } from './MarkdownMathExtension';
import type { MarkdownLiveSourceRange } from './markdownLiveSource';

/**
 * Resolve the rendered Markdown construct that hides a source range. FindBar
 * jumps to source offsets, so a match inside a rendered table, fence,
 * container, image or formula would otherwise be selected out of sight. The
 * caller opens the returned range as a source block; ordinary pointer
 * selection never calls this path.
 */
export function revealRangeForSource(state: EditorState, from: number, to: number): MarkdownLiveSourceRange | null {
  if (from > to) return null;

  const container = findContainerDirectiveBlocks(state).find(
    (block) => block.from <= from && to <= block.to,
  );
  if (container) return { from: container.from, to: container.to, kind: 'container' };

  const tree = ensureSyntaxTree(state, state.doc.length, 100) ?? syntaxTree(state);
  let match: ReturnType<typeof tree.resolveInner> | null = null;
  for (const side of [1, -1] as const) {
    let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(from, side);
    for (; node; node = node.parent) {
      if (node.name !== 'Table' && node.name !== 'FencedCode' && node.name !== 'Image') continue;
      if (node.from <= from && to <= node.to && (!match || node.to - node.from > match.to - match.from)) {
        match = node;
      }
    }
  }
  if (match) {
    const opening = state.doc.lineAt(match.from);
    if (match.name === 'Table') {
      const closing = state.doc.lineAt(match.to);
      return { from: opening.from, to: closing.to, kind: 'table' };
    }
    if (match.name === 'FencedCode') {
      const info = match.getChild('CodeInfo');
      const languageName = (info ? state.sliceDoc(info.from, info.to) : '')
        .trim()
        .split(/\s+/, 1)[0]
        .toLowerCase();
      return {
        from: opening.from,
        to: match.to,
        kind: languageName === 'mermaid' ? 'mermaid' : 'code',
      };
    }
    return { from: match.from, to: match.to, kind: 'image' };
  }

  const math = findMathSegmentsInWindow(state, from, to).find(
    (segment) => segment.from <= from && to <= segment.to,
  );
  return math ? { from: math.from, to: math.to, kind: 'math' } : null;
}

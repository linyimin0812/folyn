import type remarkParse from 'remark-parse';
import type {} from 'remark-rehype';
import type { Plugin, Processor } from 'unified';

type Root = typeof remarkParse extends Plugin<infer _Params, infer _Input, infer Output> ? Output : never;
type Node = Root['children'][number];

const ITEM_NUMBER = /^(\d{1,9})([.)])/;
const STRUCK_NUMBER = /^~~\d{1,9}([.)]) {1,4}(?=\S)/;
const STRUCK_BULLET = /^~~[-+*] {1,4}(?=\S)/;

/** Bounds are those of a parsed deletion, relative to its source line.
 * Numbers must continue a list at the same indentation. Bullets may start one. */
export function readStruckListPrefix(line: string, from: number, to: number, delimiter?: string): string | null {
  if (to > line.length || (!delimiter && from > 3) || line.slice(to).trim()) return null;
  const text = line.slice(from, to);
  const number = delimiter && STRUCK_NUMBER.exec(text);
  if (number && number[1] === delimiter) return number[0];
  if (!/^ {0,3}$/.test(line.slice(0, from))) return null;
  return STRUCK_BULLET.exec(text)?.[0] ?? null;
}

function visitBlocks(node: Root | Node, visit: (child: Node, parent: Root | Node) => void) {
  if (!('children' in node)) return;
  for (const child of node.children) {
    visit(child, node);
    if (child.type !== 'paragraph' && child.type !== 'heading') visitBlocks(child, visit);
  }
}

/** Keep source numbering and promote whole-line struck continuations to list items. */
export function remarkSourceListNumbers(this: Processor) {
  return (tree: Root, file: { value?: unknown }) => {
    if (typeof file.value !== 'string') return;
    const source = file.value;
    const struckPrefixes = new Map<number, string>();
    if (source.includes('~~')) {
      visitBlocks(tree, (block, parent) => {
        if (block.type !== 'paragraph' && block.type !== 'heading') return;
        // A lone empty bullet after struck items parses as a Setext underline.
        // Only reinterpret it when every preceding line is a struck bullet.
        const heading = block.type === 'heading' ? block.position : undefined;
        if (block.type === 'heading') {
          if (block.depth !== 2 || heading?.end.offset == null) return;
          const end = heading.end.offset;
          if (source.slice(source.lastIndexOf('\n', end - 1) + 1, end).trim() !== '-') return;
        }
        const start = parent.type === 'listItem' ? parent.position?.start : undefined;
        const delimiter = start?.offset == null ? undefined : ITEM_NUMBER.exec(source.slice(start.offset, start.offset + 10))?.[2];
        const prefixes = heading ? new Map<number, string>() : struckPrefixes;
        for (const inline of block.children) {
          if (inline.type !== 'delete' || !inline.position) continue;
          const { start: opening, end: closing } = inline.position;
          const offset = opening.offset;
          if (offset == null || closing.offset == null || opening.line !== closing.line) continue;
          const sibling = start && opening.line > start.line && opening.column === start.column;
          if (!sibling && opening.column > 4) continue;
          const lineStart = offset - opening.column + 1;
          const lineEnd = source.indexOf('\n', closing.offset);
          const line = source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd);
          const prefix = readStruckListPrefix(line, offset - lineStart, closing.offset - lineStart, sibling ? delimiter : undefined);
          if (prefix) prefixes.set(offset, prefix);
        }
        if (heading && prefixes.size === heading.end.line - heading.start.line) {
          for (const [offset, prefix] of prefixes) struckPrefixes.set(offset, prefix);
        }
      });
    }

    let listSource = source;
    if (struckPrefixes.size) {
      // Move the opening tildes behind the marker in the parser input only.
      // This keeps line and character offsets intact and lets remark parse the
      // sibling items, nested blocks, and inline formatting normally.
      const parts: string[] = [];
      let from = 0;
      for (const [offset, prefix] of [...struckPrefixes].sort(([a], [b]) => a - b)) {
        parts.push(source.slice(from, offset), prefix.slice(2), '~~');
        from = offset + prefix.length;
      }
      parts.push(source.slice(from));
      listSource = parts.join('');
      tree = this.parse(listSource) as Root;
    }

    visitBlocks(tree, (item, parent) => {
      if (item.type !== 'listItem' || parent.type !== 'list') return;
      const offset = item.position?.start.offset;
      if (offset == null) return;
      if (!parent.ordered && !struckPrefixes.has(offset)) return;
      const hProperties = { ...item.data?.hProperties };
      const marker = ITEM_NUMBER.exec(listSource.slice(offset, offset + 10));
      if (marker) hProperties.value = Number(marker[1]);
      item.data = {
        ...item.data,
        hProperties: struckPrefixes.has(offset) ? { ...hProperties, 'data-struck-list-item': '' } : hProperties,
      };
    });
    return tree;
  };
}

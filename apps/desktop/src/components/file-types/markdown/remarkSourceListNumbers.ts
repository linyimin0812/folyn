import type remarkParse from 'remark-parse';
import type {} from 'remark-rehype';
import type { Plugin, Processor } from 'unified';

type Root = typeof remarkParse extends Plugin<infer _Params, infer _Input, infer Output> ? Output : never;
type Node = Root['children'][number];
type ListItem = Extract<Node, { type: 'listItem' }>;

const ITEM_NUMBER = /^(\d{1,9})([.)])/;
const STRUCK_PREFIX = /^~~(\d{1,9})([.)]) {1,4}(?=\S)/;

export function readStruckOrderedListPrefix(source: string, delimiter: string | undefined): string | null {
  const prefix = STRUCK_PREFIX.exec(source);
  return prefix && prefix[2] === delimiter ? prefix[0] : null;
}

function visitOrderedItems(node: Root | Node, visit: (item: ListItem) => void) {
  if (node.type === 'list' && node.ordered) node.children.forEach(visit);
  if ('children' in node) {
    for (const child of node.children) visitOrderedItems(child, visit);
  }
}

/** Keep source numbering and promote whole-line struck continuations to list items. */
export function remarkSourceListNumbers(this: Processor) {
  return (tree: Root, file: { value?: unknown }) => {
    if (typeof file.value !== 'string') return;
    const source = file.value;
    const struckPrefixes = new Map<number, string>();
    if (source.includes('~~')) {
      visitOrderedItems(tree, (item) => {
        const start = item.position?.start;
        if (start?.offset == null) return;
        const delimiter = ITEM_NUMBER.exec(source.slice(start.offset, start.offset + 10))?.[2];
        for (const paragraph of item.children) {
          if (paragraph.type !== 'paragraph') continue;
          for (const inline of paragraph.children) {
            if (inline.type !== 'delete' || !inline.position) continue;
            const { start: opening, end: closing } = inline.position;
            const offset = opening.offset;
            if (offset == null || closing.offset == null) continue;
            if (opening.line <= start.line || opening.line !== closing.line || opening.column !== start.column) continue;
            const prefix = readStruckOrderedListPrefix(source.slice(offset, offset + 17), delimiter);
            if (!prefix) continue;
            const lineEnd = source.indexOf('\n', closing.offset);
            if (source.slice(closing.offset, lineEnd < 0 ? source.length : lineEnd).trim()) continue;
            struckPrefixes.set(offset, prefix);
          }
        }
      });
    }

    let numberedSource = source;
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
      numberedSource = parts.join('');
      tree = this.parse(numberedSource) as Root;
    }

    visitOrderedItems(tree, (item) => {
      const offset = item.position?.start.offset;
      if (offset == null) return;
      const marker = ITEM_NUMBER.exec(numberedSource.slice(offset, offset + 10));
      if (!marker) return;
      const hProperties = { ...item.data?.hProperties, value: Number(marker[1]) };
      item.data = {
        ...item.data,
        hProperties: struckPrefixes.has(offset) ? { ...hProperties, 'data-struck-list-item': '' } : hProperties,
      };
    });
    return tree;
  };
}

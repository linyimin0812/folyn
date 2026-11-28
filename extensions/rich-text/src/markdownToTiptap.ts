import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { JSONContent } from '@tiptap/react';
import type { ColumnAlignment } from '@folyn/markdown-table';
// Reuse markdownTable.ts's inline converter so marks (bold/italic/strike/
// code/link) map identically in paragraphs, headings and table cells — one
// mapping, no drift between the table flow and the document flow.
import { makeCell, mdastInlineToTiptap, type MdastInlineNode } from './markdownTable';
import { stripYamlFrontmatter } from './markdownPasteDetect';

// ponytail: whole-document Markdown → tiptap JSONContent converter for the
// smart paste flow — the "convert" arm of the MarkdownConvertDialog decision.
// Runs remark-parse + remark-gfm + remark-math (the same pipeline the
// markdown preview uses, plus math) and maps the mdast tree onto the
// rich-text schema. Unknown/unmapped constructs flatten to paragraph text
// instead of being dropped. Frontmatter is stripped before parsing (remark
// has no frontmatter support; without stripping, a `---` block would misparse
// as a thematic break + setext heading). Pure functions throughout — no
// prosemirror view — so this is unit-testable under the jsdom ceiling
// (file-type-editors.md), mirroring markdownTable.ts.

/** Local minimal mdast node shape (same strategy as markdownTable.ts — the
 * block-level superset of MdastInlineNode; only fields the converter reads). */
export interface MdastNode extends MdastInlineNode {
  lang?: string | null;
  meta?: string | null;
  depth?: number;
  ordered?: boolean;
  start?: number | null;
  spread?: boolean | null;
  checked?: boolean | null;
  align?: (ColumnAlignment | null)[] | null;
  // Block children (paragraph/list/code/…) instead of inline-only children.
  children?: MdastNode[];
}

const parseMarkdownDocument = (markdown: string) =>
  unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(markdown);

/**
 * Convert a full Markdown document into tiptap block JSONContent nodes
 * ready for `editor.commands.insertContent`. Frontmatter is skipped (the
 * keep-raw path preserves it by inserting the original text instead).
 * Empty/whitespace-only input yields [] (callers guard before inserting).
 */
export function markdownToTiptapBlocks(markdown: string): JSONContent[] {
  const stripped = stripYamlFrontmatter(markdown);
  if (!stripped.trim()) return [];
  const tree = parseMarkdownDocument(stripped);
  const children = (tree.children ?? []) as MdastNode[];
  return children.flatMap(blockNodeToTiptap);
}

// ── inline helpers ─────────────────────────────────────────────────────────

/**
 * Convert an mdast node's inline children to tiptap inline JSONContent,
 * dropping trailing empty text nodes (source trailing whitespace).
 */
function inlineChildren(node: MdastNode): JSONContent[] {
  const children = (node.children ?? []) as MdastInlineNode[];
  const out: JSONContent[] = [];
  for (const child of children) {
    out.push(...mdastInlineToTiptap(child));
  }
  while (out.length > 0 && out[out.length - 1].text === '') {
    out.pop();
  }
  return out;
}

// ── block mapping ──────────────────────────────────────────────────────────

function blockNodeToTiptap(node: MdastNode): JSONContent[] {
  switch (node.type) {
    case 'heading': {
      const level = Math.min(Math.max(node.depth ?? 1, 1), 6);
      const inline = inlineChildren(node);
      return [
        {
          type: 'heading',
          attrs: { level },
          content: inline.length > 0 ? inline : undefined,
        },
      ];
    }
    case 'paragraph': {
      return paragraphBlocks(node);
    }
    case 'blockquote': {
      const content = (node.children ?? []).flatMap(blockNodeToTiptap);
      return [
        {
          type: 'blockquote',
          // blockquote content is `block+` — an empty quote degrades to a
          // paragraph so the JSON never violates the schema.
          content: content.length > 0 ? content : [{ type: 'paragraph' }],
        },
      ];
    }
    case 'list': {
      return [listNode(node)];
    }
    case 'code': {
      return [
        {
          type: 'codeBlock',
          // null → CodeBlockLowlight auto-detects (defaultLanguage:null).
          attrs: { language: typeof node.lang === 'string' && node.lang ? node.lang : null },
          content: [{ type: 'text', text: node.value ?? '' }],
        },
      ];
    }
    case 'thematicBreak': {
      return [{ type: 'horizontalRule' }];
    }
    case 'table': {
      return [tableNode(node)];
    }
    case 'math': {
      return [{ type: 'blockMath', attrs: { latex: node.value ?? '' } }];
    }
    case 'yaml': {
      // Frontmatter is stripped before parsing; this arm exists only in case
      // a future pipeline parses raw text with remark-frontmatter attached.
      return [];
    }
    case 'html': {
      // Raw HTML: no HTML→tiptap conversion in this flow — land the literal
      // source as paragraph text so nothing is silently dropped.
      const text = (node.value ?? '').trim();
      if (!text) return [];
      return [{ type: 'paragraph', content: [{ type: 'text', text }] }];
    }
    default: {
      return unknownNodeFallback(node);
    }
  }
}

/**
 * Map a paragraph. Because Image is a BLOCK-level node in this schema
 * (RichTextImage is not inline), a paragraph containing images must be
 * split: runs of inline content become paragraphs and each image becomes a
 * sibling image block. A paragraph that is only an image degrades to the
 * bare image node (no empty-paragraph wrappers around it).
 */
function paragraphBlocks(node: MdastNode): JSONContent[] {
  const children = node.children ?? [];
  if (children.length === 0) return [{ type: 'paragraph' }];
  const hasImage = children.some((child) => child.type === 'image');
  if (!hasImage) {
    const inline = inlineChildren(node);
    return [{ type: 'paragraph', content: inline.length > 0 ? inline : undefined }];
  }
  const out: JSONContent[] = [];
  let run: JSONContent[] = [];
  const flush = () => {
    while (run.length > 0 && run[run.length - 1].text === '') run.pop();
    // Trim trailing whitespace from the final text run — the space right
    // before an image is source noise, not content.
    if (run.length > 0 && typeof run[run.length - 1].text === 'string') {
      const last = run[run.length - 1];
      const trimmed = (last.text as string).replace(/\s+$/, '');
      if (trimmed) last.text = trimmed;
      else run.pop();
    }
    if (run.length > 0) out.push({ type: 'paragraph', content: run });
    run = [];
  };
  for (const child of children) {
    if (child.type === 'image') {
      flush();
      out.push(imageNode(child));
    } else {
      const inline = mdastInlineToTiptap(child);
      run.push(...inline);
    }
  }
  flush();
  return out.length > 0 ? out : [{ type: 'paragraph' }];
}

function imageNode(node: MdastNode): JSONContent {
  const attrs: Record<string, unknown> = { src: node.url ?? '', alt: node.alt ?? '' };
  if (node.title) attrs.title = node.title;
  return { type: 'image', attrs };
}

/**
 * Map an mdast list. A GFM task list (any item carries a checkbox) maps to
 * TaskList/TaskItem with the checked attr; plain lists map to bullet/ordered
 * lists. listItem/taskItem content is `paragraph block*` — the first child
 * MUST be a paragraph, so an item opening with another block (e.g. `1. > q`)
 * gets an empty leading paragraph prepended to stay schema-valid.
 */
function listNode(node: MdastNode): JSONContent {
  const items = node.children ?? [];
  const isTaskList = items.some((item) => item.checked != null);
  if (isTaskList) {
    return {
      type: 'taskList',
      content: items.map((item) => {
        const content = ensureParagraphFirst((item.children ?? []).flatMap(blockNodeToTiptap));
        return {
          type: 'taskItem',
          attrs: { checked: item.checked === true },
          content,
        };
      }),
    };
  }
  const list: JSONContent = {
    type: node.ordered ? 'orderedList' : 'bulletList',
    // orderedList's start attr is only emitted when the list doesn't start
    // at 1 (tiptap defaults to 1).
    ...(node.ordered && typeof node.start === 'number' && node.start !== 1
      ? { attrs: { start: node.start } }
      : {}),
    content: items.map((item) => ({
      type: 'listItem',
      content: ensureParagraphFirst((item.children ?? []).flatMap(blockNodeToTiptap)),
    })),
  };
  return list;
}

function ensureParagraphFirst(content: JSONContent[]): JSONContent[] {
  if (content.length === 0 || content[0].type !== 'paragraph') {
    return [{ type: 'paragraph' }, ...content];
  }
  return content;
}

/**
 * Map an mdast table. Reuses markdownTable.ts's makeCell so header/align
 * attrs and the cell paragraph wrapping match the table-paste flow exactly.
 * The first row is the GFM header row.
 */
function tableNode(node: MdastNode): JSONContent {
  const rows = node.children ?? [];
  const aligns = node.align ?? [];
  return {
    type: 'table',
    content: rows.map((row, rowIndex) => ({
      type: 'tableRow',
      content: (row.children ?? []).map((cell, cellIndex) =>
        makeCell(inlineChildren(cell), rowIndex === 0, aligns[cellIndex] ?? null),
      ),
    })),
  };
}

/**
 * Unknown mdast node types (container directives like `:::callout` if a
 * directive plugin is ever attached, or future mdast extensions) flatten:
 * container-ish nodes recurse into their children, leaf nodes land their
 * raw value as paragraph text. Content is never dropped.
 */
function unknownNodeFallback(node: MdastNode): JSONContent[] {
  if (node.children && node.children.length > 0) {
    return node.children.flatMap(blockNodeToTiptap);
  }
  const text = node.value ?? '';
  if (!text) return [];
  return [{ type: 'paragraph', content: [{ type: 'text', text }] }];
}

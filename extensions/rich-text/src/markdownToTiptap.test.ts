import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/react';
import { markdownToTiptapBlocks } from './markdownToTiptap';
import { getRichTextExtensions } from './richTextExtensions';

// Expected node shapes mirror the rich-text schema exactly:
//   heading attrs.level, codeBlock attrs.language, taskList/taskItem
//   (attrs.checked), bulletList/orderedList (attrs.start when ≠1),
//   table/tableRow/tableHeader|tableCell (attrs.align), blockMath/inlineMath
//   (attrs.latex), image (block-level, attrs.src/alt).

const text = (t: string) => ({ type: 'text', text: t });

describe('markdownToTiptapBlocks blocks', () => {
  it('converts an empty document to []', () => {
    expect(markdownToTiptapBlocks('')).toEqual([]);
    expect(markdownToTiptapBlocks('   \n  ')).toEqual([]);
  });

  it('converts ATX headings h1..h6 with levels', () => {
    expect(markdownToTiptapBlocks('# Title')).toEqual([
      { type: 'heading', attrs: { level: 1 }, content: [text('Title')] },
    ]);
    expect(markdownToTiptapBlocks('###### six')).toEqual([
      { type: 'heading', attrs: { level: 6 }, content: [text('six')] },
    ]);
  });

  it('converts a paragraph with inline marks', () => {
    expect(markdownToTiptapBlocks('**bold** plain')).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          text(' plain'),
        ],
      },
    ]);
    expect(markdownToTiptapBlocks('_em_')).toEqual([
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'em', marks: [{ type: 'italic' }] }],
      },
    ]);
    expect(markdownToTiptapBlocks('~~gone~~')).toEqual([
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'gone', marks: [{ type: 'strike' }] }],
      },
    ]);
    expect(markdownToTiptapBlocks('`code`')).toEqual([
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'code', marks: [{ type: 'code' }] }],
      },
    ]);
  });

  it('converts a link with tiptap link mark attrs', () => {
    expect(markdownToTiptapBlocks('[t](https://x.com)')).toEqual([
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 't',
            marks: [
              {
                type: 'link',
                attrs: {
                  href: 'https://x.com',
                  target: '_blank',
                  rel: 'noopener noreferrer nofollow',
                  class: null,
                },
              },
            ],
          },
        ],
      },
    ]);
  });

  it('converts a bullet list', () => {
    expect(markdownToTiptapBlocks('- a\n- b')).toEqual([
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [text('a')] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [text('b')] }] },
        ],
      },
    ]);
  });

  it('converts an ordered list, emitting start only when ≠ 1', () => {
    expect(markdownToTiptapBlocks('1. a\n2. b')).toEqual([
      {
        type: 'orderedList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [text('a')] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [text('b')] }] },
        ],
      },
    ]);
    expect(markdownToTiptapBlocks('3. a')).toEqual([
      {
        type: 'orderedList',
        attrs: { start: 3 },
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [text('a')] }] },
        ],
      },
    ]);
  });

  it('converts task lists with the checked attr', () => {
    expect(markdownToTiptapBlocks('- [ ] a\n- [x] b')).toEqual([
      {
        type: 'taskList',
        content: [
          {
            type: 'taskItem',
            attrs: { checked: false },
            content: [{ type: 'paragraph', content: [text('a')] }],
          },
          {
            type: 'taskItem',
            attrs: { checked: true },
            content: [{ type: 'paragraph', content: [text('b')] }],
          },
        ],
      },
    ]);
  });

  it('keeps listItem schema-valid when an item opens with a block (1. > q)', () => {
    // listItem content is `paragraph block*` — a leading non-paragraph gets an
    // empty paragraph prepended.
    const blocks = markdownToTiptapBlocks('1. > quoted');
    const item = (blocks[0] as { content: { type: string }[] }).content[0];
    expect(item.type).toBe('listItem');
    const itemContent = (blocks[0] as { content: { content: { type: string }[] }[] }).content[0].content;
    expect(itemContent[0].type).toBe('paragraph');
    expect(itemContent[1]).toEqual({
      type: 'blockquote',
      content: [{ type: 'paragraph', content: [text('quoted')] }],
    });
  });

  it('converts nested lists', () => {
    expect(markdownToTiptapBlocks('- a\n  - b')).toEqual([
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [text('a')] },
              {
                type: 'bulletList',
                content: [
                  { type: 'listItem', content: [{ type: 'paragraph', content: [text('b')] }] },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });

  it('converts a code block with and without a language', () => {
    expect(markdownToTiptapBlocks('```js\nvar x = 1\n```')).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: 'js' },
        content: [text('var x = 1')],
      },
    ]);
    expect(markdownToTiptapBlocks('```\nx\n```')).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: null },
        content: [text('x')],
      },
    ]);
  });

  it('converts a blockquote', () => {
    expect(markdownToTiptapBlocks('> quoted')).toEqual([
      {
        type: 'blockquote',
        content: [{ type: 'paragraph', content: [text('quoted')] }],
      },
    ]);
  });

  it('converts a thematic break to a horizontal rule', () => {
    expect(markdownToTiptapBlocks('above\n\n---\n\nbelow')).toEqual([
      { type: 'paragraph', content: [text('above')] },
      { type: 'horizontalRule' },
      { type: 'paragraph', content: [text('below')] },
    ]);
  });

  it('converts a gfm table with header row and alignment', () => {
    expect(markdownToTiptapBlocks('| A | B |\n| --- | --- |\n| 1 | 2 |')).toEqual([
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [text('A')] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [text('B')] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [text('1')] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [text('2')] }] },
            ],
          },
        ],
      },
    ]);
    expect(markdownToTiptapBlocks('| A |\n| :---: |\n| 1 |')).toEqual([
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                attrs: { align: 'center' },
                content: [{ type: 'paragraph', content: [text('A')] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              // Alignment applies to body cells too — same as the table flow.
              {
                type: 'tableCell',
                attrs: { align: 'center' },
                content: [{ type: 'paragraph', content: [text('1')] }],
              },
            ],
          },
        ],
      },
    ]);
  });

  it('converts block math to blockMath with the latex attr', () => {
    expect(markdownToTiptapBlocks('$$\nE=mc^2\n$$')).toEqual([
      { type: 'blockMath', attrs: { latex: 'E=mc^2' } },
    ]);
  });

  it('converts inline math to inlineMath between text runs', () => {
    expect(markdownToTiptapBlocks('inline $x$ math')).toEqual([
      {
        type: 'paragraph',
        content: [
          text('inline '),
          { type: 'inlineMath', attrs: { latex: 'x' } },
          text(' math'),
        ],
      },
    ]);
  });

  it('splits a paragraph around images (image is a block node here)', () => {
    expect(markdownToTiptapBlocks('![alt](https://x.com/i.png)')).toEqual([
      { type: 'image', attrs: { src: 'https://x.com/i.png', alt: 'alt' } },
    ]);
    const blocks = markdownToTiptapBlocks('before ![a](u.png) after');
    expect(blocks).toEqual([
      { type: 'paragraph', content: [text('before')] },
      { type: 'image', attrs: { src: 'u.png', alt: 'a' } },
      { type: 'paragraph', content: [text(' after')] },
    ]);
  });

  it('images inside a heading degrade to alt text (headings are inline-only)', () => {
    expect(markdownToTiptapBlocks('# ![pic](u.png)')).toEqual([
      { type: 'heading', attrs: { level: 1 }, content: [text('pic')] },
    ]);
  });

  it('skips YAML frontmatter on convert (body follows)', () => {
    expect(markdownToTiptapBlocks('---\ntitle: x\n---\n# Hi')).toEqual([
      { type: 'heading', attrs: { level: 1 }, content: [text('Hi')] },
    ]);
    expect(markdownToTiptapBlocks('---\ntitle: x\n---')).toEqual([]);
  });

  it('unknown container syntax lands as plain paragraph text', () => {
    // No remark-directive plugin: `:::callout` stays literal source text.
    expect(markdownToTiptapBlocks(':::callout\nhi\n:::')).toEqual([
      { type: 'paragraph', content: [text(':::callout\nhi\n:::')] },
    ]);
  });

  it('converts a multi-construct document end to end', () => {
    const md = [
      '# Notes',
      '',
      'Some **bold** intro.',
      '',
      '- item one',
      '- item two',
      '',
      '```ts',
      'const x: number = 1',
      '```',
    ].join('\n');
    const blocks = markdownToTiptapBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'bulletList',
      'codeBlock',
    ]);
  });
});

// ── schema validity ─────────────────────────────────────────────────────────
// ponytail: jsdom can't host a prosemirror view, but nodeFromJSON + check()
// need no view — so the converter output is verifiably schema-valid here.
// insertContent validates nodes with check() at dispatch time; a violation
// would make the paste silently fall back to raw text.

describe('markdownToTiptapBlocks schema validity', () => {
  const schema = getSchema(getRichTextExtensions());

  const docs: [string, string][] = [
    ['heading', '# H1\n## H2'],
    ['task list', '- [ ] a\n- [x] b'],
    ['nested list', '- a\n  - b\n    1. c'],
    ['blockquote with list', '> quoted\n> - item'],
    ['code block', '```js\nvar x = 1\n```'],
    ['table with align', '| A | B |\n| :---: | ---: |\n| 1 | 2 |'],
    ['math', '$$\nE=mc^2\n$$\nand $x$ inline'],
    ['image paragraph split', 'before ![a](u.png) after'],
    ['list item starting with a block', '1. > quoted'],
    ['frontmatter body', '---\ntitle: x\n---\n# Hi'],
  ];

  it.each(docs)('converted output for %s is schema-valid', (_label, md) => {
    const blocks = markdownToTiptapBlocks(md);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const node = schema.nodeFromJSON(block);
      // Node#check is void — it throws RangeError on schema violations.
      expect(() => node.check()).not.toThrow();
    }
  });

  it('a full fragment of all blocks checks', () => {
    const md = [
      '---',
      'title: doc',
      '---',
      '# Title',
      '',
      'Text with **bold**, _em_, `code`, [link](https://x.com) and $math$.',
      '',
      '> quote',
      '',
      '- [ ] todo',
      '- [x] done',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '```js',
      'code()',
      '```',
      '',
      '$$\nE=mc^2\n$$',
    ].join('\n');
    const blocks = markdownToTiptapBlocks(md);
    for (const block of blocks) {
      const node = schema.nodeFromJSON(block);
      // Node#check is void — it throws RangeError on schema violations.
      expect(() => node.check()).not.toThrow();
    }
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'blockquote',
      'taskList',
      'table',
      'codeBlock',
      'blockMath',
    ]);
  });
});

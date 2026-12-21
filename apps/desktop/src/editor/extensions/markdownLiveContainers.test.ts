// @vitest-environment jsdom
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { activeContainerBlocks, findContainerDirectiveBlocks } from './markdownLiveContainers';

// research/live-zoom-cursor-fix.md 追加六 — the live scanner's directive
// semantics: fence pairing (≥ colons), no space before the name, no trailing
// colons, fenced-code immunity, outermost-only nesting, and remark's
// unclosed/indented-fence behavior (run to the parent's end; indent windows
// relative to the enclosing list item's content column).
const language = markdown({ base: markdownLanguage });

function scan(doc: string): Array<{ from: number; to: number; base: number }> {
  return findContainerDirectiveBlocks(EditorState.create({ doc, extensions: language }));
}

describe('findContainerDirectiveBlocks', () => {
  it('finds a simple container from the open line start to the close line end', () => {
    const doc = '# Review\n\n:::note\n内容\n:::\n\nKeep reading.';
    const blocks = scan(doc);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({ from: doc.indexOf(':::note'), to: doc.indexOf(':::\n\nKeep') + 3, base: 0 });
  });

  it('emits only the outermost block for nested containers', () => {
    const doc = ':::a\n::::b\nx\n::::\n:::';
    const blocks = scan(doc);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({ from: 0, to: doc.length, base: 0 });
  });

  it('runs a container whose close fence has fewer colons to the document end', () => {
    // remark ground truth: a `:::` line cannot close a `::::a` fence — it
    // is content, and the unclosed container runs to the parent's end
    // (the document end here, swallowing the trailing `y`).
    const doc = '::::a\nx\n:::\ny';
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: 0, to: doc.length, base: 0 }]);
  });

  it('runs a container left unclosed at the end of the document', () => {
    // remark ground truth: an unclosed container runs to the parent's end
    // (the document end), so the live view renders it instead of dropping
    // it to source while the reading view shows the container.
    const doc = ':::a\nx';
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: 0, to: doc.length, base: 0 }]);
  });

  it('emits the outermost unclosed container when inner tabs stay open', () => {
    // remark ground truth (ScratchRemarkContainers case C): the single
    // final `:::` closes the innermost tab only; tabs and tab A stay open
    // and run to the document end — the live view must render the same
    // block (the outer widget renders the inner nesting via remark).
    const doc = [':::tabs', ':::tab{label="A"}', 'A content', ':::tab{label="B"}', 'B content', ':::'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: 0, to: doc.length, base: 0 }]);
  });

  it('does not recognize a space between the colons and the name', () => {
    expect(scan('::: note\nx\n:::')).toHaveLength(0);
  });

  it('ignores directive fences inside fenced code blocks', () => {
    const doc = '# Review\n\n```js\n:::note\n```\n\nKeep reading.';
    expect(scan(doc)).toHaveLength(0);
  });

  it('does not recognize trailing colons after the name', () => {
    expect(scan(':::a:::\nx\n:::')).toHaveLength(0);
  });

  it('rejects a 4-space top-level fence after a paragraph (lazy continuation text)', () => {
    // Lezer keeps this line in the paragraph (no CodeBlock), so only the
    // indent window can reject it — micromark caps top-level fences at 3.
    expect(scan('para text\n    :::note\n    x\n    :::')).toHaveLength(0);
  });

  it('accepts a container indented to a list item content column and records the base', () => {
    // remark ground truth (ScratchRemarkContainers case D): the callout
    // fence sits exactly at the nested item's content column (4) — accepted
    // inside the item. The recorded base lets the widget strip the item's
    // indentation before rendering (remark-directive fences cap at 3).
    const doc = ['- item', '  - nested', '    :::callout', '    内容', '    :::'].join('\n');
    const blocks = scan(doc);
    // from is the OPEN LINE start (the replace hides the item indentation).
    expect(blocks).toEqual([{ from: doc.indexOf('    :::callout'), to: doc.length, base: 4 }]);
  });

  it('accepts a 2-space container inside a list item', () => {
    const doc = ['- item', '  :::callout', '  内容', '  :::'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: doc.indexOf('  :::callout'), to: doc.length, base: 2 }]);
  });

  it('starts a fence at the escaped level when it is indented below the item column', () => {
    // remark ground truth: `- item`'s content column is 2; a fence at
    // indent 0 interrupts the lazy paragraph and builds a TOP-level
    // container (base 0), closing the list.
    const doc = ['- item', ':::c', 'x', ':::'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: doc.indexOf(':::c'), to: doc.length, base: 0 }]);
  });

  it('starts a fence at top level inside a lazy blockquote continuation', () => {
    // remark ground truth: the `:::c` line (no `>`) is a lazy continuation
    // of the quote's paragraph, which the fence interrupts — the container
    // is top level. The old scanner accepted this by accident (indent ≤ 3);
    // keep it correct deliberately.
    const doc = ['> quote', ':::c', 'x', ':::'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: doc.indexOf(':::c'), to: doc.length, base: 0 }]);
  });

  it('ends an unclosed in-list container at the parent boundary remark ends it at', () => {
    // remark ground truth: the unclosed container ends at the item's end —
    // the first non-blank line dedented below the item's content column.
    const doc = ['- item', '  :::callout', '  content', 'after'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: doc.indexOf('  :::callout'), to: doc.indexOf('after') - 1, base: 2 }]);
  });

  it('ends an unclosed in-list container at a new item line, not before it', () => {
    // remark ground truth: with the next line a sibling item marker, the
    // container covers through the last content line of its own item.
    const doc = ['- item', '  :::callout', '  content', '- second'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: doc.indexOf('  :::callout'), to: doc.indexOf('- second') - 1, base: 2 }]);
  });

  it('does not close an in-list container with a dedented close fence (parent ends instead)', () => {
    // The `:::` at indent 0 is outside the close window [2, 5]; it is not a
    // close — remark leaves it as text and ends the container at the item.
    const doc = ['- item', '  :::callout', '  content', ':::'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: doc.indexOf('  :::callout'), to: doc.indexOf('\n:::'), base: 2 }]);
  });

  it('closes a surviving outer container when the dedent ends only the inner one', () => {
    // remark ground truth: the inner container lives in the nested item
    // (content column 4); the `  y` line at column 2 ends the nested item
    // and with it the inner directive, so the `  :::` at column 2 fits the
    // OUTER container's window and closes it — the block ends at the close
    // line and the trailing `  tail` stays OUTSIDE the container (the
    // outermost-only scan that kept the outer open swallowed it).
    const doc = ['- item', '  :::outer', '  - nested', '    :::inner', '    x', '  y', '  :::', '  tail'].join('\n');
    const blocks = scan(doc);
    expect(blocks).toEqual([{ from: doc.indexOf('  :::outer'), to: doc.indexOf('\n  tail'), base: 2 }]);
  });
});

describe('activeContainerBlocks', () => {
  it('ignores selection and excludes only the source-editing range', () => {
    const doc = 'intro\n\n:::callout\n\n- item one\n- item two\n\n:::\n\noutro';
    const state = EditorState.create({
      doc,
      selection: EditorSelection.range(doc.indexOf('item one'), doc.indexOf('item two') + 4),
      extensions: language,
    });
    expect(activeContainerBlocks(state, null)).toHaveLength(1);
    const from = doc.indexOf(':::callout');
    const to = doc.indexOf(':::', from + 3) + 3;
    expect(activeContainerBlocks(state, { from, to })).toEqual([]);
    expect(activeContainerBlocks(state, { from: 0, to: 5 })).toHaveLength(1);
  });
});

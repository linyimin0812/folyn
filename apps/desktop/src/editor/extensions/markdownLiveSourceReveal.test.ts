// @vitest-environment jsdom
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { revealRangeForSource } from './markdownLiveSourceReveal';

const language = markdown({ base: markdownLanguage });

function locate(doc: string, from: number, to = from) {
  return revealRangeForSource(EditorState.create({ doc, extensions: language }), from, to);
}

describe('revealRangeForSource', () => {
  it('resolves an enclosing container as the outermost source block', () => {
    const doc = 'intro\n\n:::callout\n**注意**\n\n```js\nconst x = 1;\n```\n:::\n\noutro';
    const position = doc.indexOf('x = 1');
    expect(locate(doc, position, position + 1)).toEqual({
      from: doc.indexOf(':::callout'),
      to: doc.indexOf(':::', doc.indexOf(':::callout') + 3) + 3,
      kind: 'container',
    });
  });

  it('resolves fenced code and mermaid fences, including a collapsed caret at the closing fence', () => {
    const code = 'Before.\n\n```js\nconst value = 1;\n```\n\nAfter.';
    const closingEnd = code.indexOf('```', code.indexOf('```js') + 3) + 3;
    expect(locate(code, code.indexOf('value'))).toEqual({
      from: code.indexOf('```js'),
      to: closingEnd,
      kind: 'code',
    });
    const codeState = EditorState.create({ doc: code, extensions: language });
    expect(revealRangeForSource(codeState, closingEnd, closingEnd)).toMatchObject({ kind: 'code' });

    const mermaid = 'Before.\n\n```mermaid\ngraph TD; A-->B;\n```\n\nAfter.';
    expect(locate(mermaid, mermaid.indexOf('graph'))).toMatchObject({ kind: 'mermaid' });
  });

  it('resolves a GFM table by its whole source lines', () => {
    const doc = '# Review\n\n| Endpoint | Timeout |\n| --- | ---: |\n| GET /orders | 10 s |\n\nEnd';
    const cell = doc.indexOf('10 s');
    expect(locate(doc, cell, cell + 4)).toEqual({
      from: doc.indexOf('| Endpoint'),
      to: doc.indexOf('\n\nEnd'),
      kind: 'table',
    });
  });

  it('resolves inline images and formulas', () => {
    const image = 'intro\n\n![timeout note](timeout.png)\n\noutro';
    expect(locate(image, image.indexOf('timeout note'), image.indexOf('timeout note') + 4)).toEqual({
      from: image.indexOf('!['),
      to: image.indexOf(')') + 1,
      kind: 'image',
    });

    const math = 'A timeout of $t + 1$ seconds.';
    expect(locate(math, math.indexOf('t +'), math.indexOf('t +') + 3)).toEqual({
      from: math.indexOf('$'),
      to: math.lastIndexOf('$') + 1,
      kind: 'math',
    });
  });

  it('returns null for ordinary prose', () => {
    const doc = 'Just **prose** with [a link](https://example.test).';
    expect(locate(doc, doc.indexOf('prose'), doc.indexOf('prose') + 5)).toBeNull();
  });
});

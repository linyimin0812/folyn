import { describe, it, expect } from 'vitest';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import remarkRehype from 'remark-rehype';
import rehypeReact from 'rehype-react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { remarkSourceListNumbers } from './remarkSourceListNumbers';

// Same remark → rehype-react path as MarkdownPreview, so the assertion also
// covers hProperties.value surviving as the React `value` prop on <li>.
function render(md: string): string {
  const result = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkSourceListNumbers)
    .use(remarkBreaks)
    .use(remarkRehype)
    .use(rehypeReact, { jsx, jsxs, Fragment } as any)
    .processSync(md).result as any;
  return renderToStaticMarkup(result);
}

const liValues = (html: string) =>
  [...html.matchAll(/<li([^>]*)>/g)].map((m) => /value="(\d+)"/.exec(m[1])?.[1] ?? null);

describe('remarkSourceListNumbers', () => {
  it('renders whole-line struck list continuations as sibling items', () => {
    const md = [
      '# Quill使用问题',
      '',
      '1. 从大文件切换到其他文件，会很卡',
      '~~2. 实现一个工作日程安排插件~~',
      '~~3. 实现一个**知识库**的插件~~',
      '4. 实现一个数据库查看的插件，支持不同数据库',
    ].join('\n');
    const html = render(md);
    expect(liValues(html)).toEqual(['1', '2', '3', '4']);
    expect(html).toContain('<li value="2" data-struck-list-item=""><del>实现一个工作日程安排插件</del></li>');
    expect(html).toContain('<li value="3" data-struck-list-item=""><del>实现一个<strong>知识库</strong>的插件</del></li>');
  });

  it.each(['-', '*', '+'])('handles standalone and continued struck %s bullets', (marker) => {
    const html = render(`~~${marker} First~~\r\n${marker} Next\r\n~~${marker} Last~~  `);
    expect(liValues(html)).toEqual([null, null, null]);
    expect(html).toContain('<li data-struck-list-item=""><del>First</del></li>');
    expect(html).toContain('<li data-struck-list-item=""><del>Last</del></li>');
  });

  it('preserves real headings, partial deletions, rules and literal bullets in code', () => {
    const html = render([
      '标题', '-', '', '~~- 标题~~', '---', '', '标题', '~~- 说明~~', '-', '',
      '正文 ~~- 部分~~', '~~- 开头~~ 和 ~~结尾~~', '', '---', '',
      '```md', '~~- 代码~~', '-', '```',
    ].join('\n'));
    expect(liValues(html)).toEqual([]);
    expect(html.match(/<h2>/g)).toHaveLength(3);
    expect(html).toContain('<del>- 部分</del>');
    expect(html).toContain('<del>- 开头</del> 和 <del>结尾</del>');
    expect(html).toContain('<hr');
    expect(html).toContain('~~- 代码~~');
  });

  it('preserves indented continuations, inline deletion, and code fences', () => {
    const html = render('1. A\n   ~~2. Indented prose~~\n~~3. Deleted prefix~~ and more\n\n```md\n~~4. Code~~\n```');
    expect(liValues(html)).toEqual(['1']);
    expect(html).toContain('<del>2. Indented prose</del>');
    expect(html).toContain('<del>3. Deleted prefix</del> and more');
    expect(html).toContain('~~4. Code~~');
  });

  it('keeps a normal consecutive list as 1, 2, 3', () => {
    expect(liValues(render('1. a\n2. b\n3. c'))).toEqual(['1', '2', '3']);
  });

  it('supports the paren delimiter', () => {
    expect(liValues(render('3) a\n7) b'))).toEqual(['3', '7']);
  });

  it('leaves unordered lists untouched', () => {
    expect(liValues(render('- a\n- b'))).toEqual([null, null]);
  });
});

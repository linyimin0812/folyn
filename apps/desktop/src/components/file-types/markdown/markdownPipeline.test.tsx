// @vitest-environment jsdom
/**
 * Parity tests for chunked markdown rendering (Phase A2 of the
 * markdown-large-file-open-lag fix): rendering a document chunk-by-chunk
 * through the shared pipeline (with '\n' padding + per-chunk blank-gap
 * offset/totalLines) must match the full-document render.
 *
 * What is asserted, and why:
 *
 * 1. STRICT mode (default — docs whose every root element carries
 *    data-source-line): the ENTIRE normalized child sequence must match —
 *    same tags, same data-source-line stamps, same .md-blank-gap heights.
 *    This is the contract cursor-sync (block queries), gap compensation
 *    (children walk) and export extraction depend on.
 *
 * 2. STRUCTURE mode (docs containing nodes that render WITHOUT
 *    data-source-line and without source positions — mjx-containers from
 *    display math, the raw-tag fallback for unknown tags with an empty
 *    component map, link reference definitions that render nothing): the
 *    STAMPED entry sequence (tags + lines + root text) must still match
 *    exactly, but gap heights/positions are compared loosely. Reason: the
 *    full render's static gap arithmetic cannot see those nodes — it
 *    overcounts their lines as blanks (e.g. a gap after display math is
 *    sized for blank+math lines) or emits a trailing gap where the doc ends
 *    in unstamped content; the per-chunk arithmetic counts the REAL blank
 *    lines (the chunker knows the spanning regions), so the two disagree
 *    statically exactly where the full value is wrong. The runtime gap
 *    compensation (MarkdownPreview's useLayoutEffect) pins every following
 *    block to the editor's line grid in both modes, equalizing the final
 *    geometry — and no consumer reads static gap heights.
 *
 * The walker inspects only the rehype-react root's TOP-LEVEL children;
 * deep structure is covered by the full-render suites (renderMarkdown.test.ts
 * / MarkdownPreview.*), and chunk-boundary-vs-parser-node parity is covered
 * by chunkMarkdown.test.ts (assertTilesNodes).
 */
import { describe, it, expect } from 'vitest';
import { isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseFrontmatter } from './frontmatter';
import { chunkMarkdown } from './chunkMarkdown';
import { renderMarkdownBody, type MarkdownPipelineOptions } from './markdownPipeline';

/** Minimal component map — parity must hold with zero custom components. */
const CM: Record<string, React.ComponentType<any>> = {};

it('keeps escaped dashes as text and distinguishes horizontal rules from Setext headings', () => {
  const body = [
    '\\---', '', '---', '', '标题', '---', '',
    '行内 \\--- 示例', '', '```', '\\---', '```',
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 3 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelector('p')?.textContent).toBe('---');
  expect(Array.from(doc.querySelectorAll('hr'), hr => hr.dataset.sourceLine)).toEqual(['6']);
  expect(doc.querySelector('h2')?.textContent).toBe('标题');
  expect(doc.querySelector('pre')?.textContent?.trim()).toBe('\\---');
  expect(doc.body.textContent).toContain('行内 --- 示例');
});

it('gives struck ordered items their own source lines in a synced split preview', () => {
  const body = '1. Open\n~~2. Finished~~\n3. Open\n~~4. Finished~~';
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 3, blankGap: { offset: 3 } }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const items = Array.from(doc.querySelectorAll('ol > li'));
  expect(items.map(item => [item.getAttribute('value'), item.getAttribute('data-source-line')])).toEqual([
    ['1', '4'], ['2', '5'], ['3', '6'], ['4', '7'],
  ]);
  expect(items.map(item => item.querySelector('del')?.textContent ?? null)).toEqual([null, 'Finished', null, 'Finished']);
});

it('keeps struck bullets and a trailing empty item out of Setext headings', () => {
  const body = [
    '- 左侧扩展支持拖动排序，并持久化顺序', '',
    '~~- 数据库扩展查询页中的语句要持久化存储~~',
    '~~- 通过sql查询出来的结果表支持**双击修改**、全选等内容~~', '-',
  ].join('\n');
  for (const blankGap of [undefined, { offset: 12, totalLines: 17 }]) {
    const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 12, blankGap }));
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('h2')).toBeNull();
    const items = Array.from(doc.querySelectorAll('ul > li'));
    expect(items.map(item => item.getAttribute('data-source-line'))).toEqual(['13', '15', '16', '17']);
    expect(items.map(item => item.hasAttribute('data-struck-list-item'))).toEqual([false, true, true, false]);
    expect(items[1].querySelector('del')?.textContent).toBe('数据库扩展查询页中的语句要持久化存储');
    expect(items[2].querySelector('del strong')?.textContent).toBe('双击修改');
    expect(items[3].textContent).toBe('');
  }
  expectChunkedMatchesFull(body);
});

it('reflows soft source breaks in reading mode and keeps explicit breaks', () => {
  const body = [
    'A paragraph manually wrapped',
    'across source lines.',
    '',
    'An intentional line break.  ',
    'The next line.',
    '',
    '<workflow-example>',
    'Literal source text.',
    '</workflow-example>',
  ].join('\n');
  const opts = { componentMap: CM, sourceLineOffset: 2 };
  const readingHtml = renderToStaticMarkup(renderMarkdownBody(body, opts));
  const readingDoc = new DOMParser().parseFromString(readingHtml, 'text/html');
  const [reflowed, hardBreak, raw] = Array.from(readingDoc.querySelectorAll('p'));
  expect(reflowed.textContent?.replace(/\s+/g, ' ')).toBe('A paragraph manually wrapped across source lines.');
  expect(reflowed.querySelector('br')).toBeNull();
  expect(reflowed.getAttribute('data-source-line')).toBe('3');
  expect(hardBreak.querySelectorAll('br')).toHaveLength(1);
  expect(raw.querySelectorAll('br')).toHaveLength(2);

  const syncedHtml = renderToStaticMarkup(renderMarkdownBody(body, { ...opts, blankGap: { offset: 2 } }));
  const syncedDoc = new DOMParser().parseFromString(syncedHtml, 'text/html');
  expect(syncedDoc.querySelector('p')?.querySelectorAll('br')).toHaveLength(1);
});

it('aligns mixed-script body prose by paragraph without rewriting words or explicit breaks', () => {
  const body = [
    '文档工作台用于组织人员和 **Agent** 共同完成项目工作。用户在成员管理中准备执行者，查看 `v1.28` 的交付结果。',
    '',
    '在客户端启用接口版本v1.28，查看当前任务。  ',
    '下一行继续说明。',
    '',
    'このプロジェクトでは、Agent の処理状況を確認できます。',
    '',
    'Open the 工作台 to review the latest updates.',
    '',
    '한국어 문장에서 Agent 작업을 확인합니다.',
    '',
    '<p align="center">手动居中的中文内容。</p>',
    '',
    '<workflow-example>',
    '保留原始文本的对齐。',
    '</workflow-example>',
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const paragraphs = Array.from(doc.querySelectorAll('p'));
  expect(paragraphs.map(p => p.hasAttribute('data-justify-cjk'))).toEqual([
    true, true, true, false, false, false, false,
  ]);
  expect(paragraphs[0].querySelector('code')?.textContent).toBe('v1.28');
  expect(paragraphs[1].textContent).toContain('在客户端启用接口版本v1.28');
  expect(paragraphs[1].querySelectorAll('br')).toHaveLength(1);
});

it('lets inline identifiers wrap within justified list text without changing copied text', () => {
  const identifier = 'DocumentPreviewLayoutManager.resolveWidth';
  const body = [
    `1. 生成文档预览时，先读取当前页面的布局设置，再调用 \`${identifier}\` 获取结果。计算完成后返回页面的宽度和边距，布局结果只在内存中缓存。`,
    '   - English text with `code`.',
    '',
    '也可以查看 **[`resolveWidth`](#api)** 的接口说明和调用示例。',
  ].join('\n');
  const preview = document.createElement('div');
  preview.className = 'md-preview';
  preview.innerHTML = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const style = document.createElement('style');
  style.textContent = readFileSync(resolve(__dirname, '../../../styles/markdown-preview.css'), 'utf8');
  preview.append(style);
  document.body.append(preview);
  try {
    const code = preview.querySelector('li[data-justify-cjk] > code')!;
    expect(code.textContent).toBe(identifier);
    expect(getComputedStyle(code).wordBreak).toBe('break-all');
    expect(getComputedStyle(preview.querySelector('p strong a code')!).wordBreak).toBe('break-all');
    expect(getComputedStyle(preview.querySelector('li li code')!).wordBreak).not.toBe('break-all');
  } finally {
    preview.remove();
  }
});

it('allows a break between inline file extensions without changing the text or forcing a new line', () => {
  const body = [
    '直接上传支持文本文件以及 `.png`、`.jpg`、`.jpeg`、`.svg` 和 `.pdf`。压缩包中也可以包含相同的文件类型。',
    '',
    '- 其他类型：`.txt`，`.md`，`.html`',
    '',
    '```',
    '.png、.jpg、.svg',
    '```',
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const prose = doc.querySelector('p[data-justify-cjk]')!;
  expect(prose.textContent).toBe(body.split('\n')[0].replaceAll('`', ''));
  expect(Array.from(prose.querySelectorAll('wbr + code'), code => code.textContent)).toEqual(['.jpg', '.jpeg', '.svg']);
  expect(prose.querySelector('br')).toBeNull();
  expect(doc.querySelectorAll('li wbr + code')).toHaveLength(2);
  expect(doc.querySelector('pre wbr')).toBeNull();
});

it('justifies mixed Chinese quotations paragraph by paragraph and preserves run output', () => {
  const body = [
    '> **2026-10-27 调整**：云端 Agent 任务的提交交付在云端会话页内完成。',
    '>',
    '> The next paragraph keeps its normal word spacing.',
    '',
    '<!-- Result -->',
    '',
    '> 任务名称    执行时间    运行状态',
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const quotes = Array.from(doc.querySelectorAll('blockquote > p'));
  expect(quotes.map(p => p.hasAttribute('data-justify-cjk'))).toEqual([true, false, false]);
  expect(quotes[2].parentElement?.classList.contains('run-result')).toBe(true);
});

it('justifies list prose dominated by Han or kana independently of the UI locale', () => {
  const body = [
    '- **我的**：展示本人创建的 Agent 和已接入的本地执行体。',
    '  - Nested English words keep their normal spacing.',
    '- English prose may mention 中文 but should keep its normal spacing.',
    '- 한국어 목록 항목은 자연스러운 단어 간격을 유지합니다.',
    '',
    '1. この項目は日本語の文章です。',
    '',
    '   A second paragraph is written in English.',
    '',
    '列表外的中文段落。',
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(Array.from(doc.querySelectorAll('[data-justify-cjk]'), (element) => [element.tagName, element.firstChild?.textContent])).toEqual([
    ['LI', '我的'],
    ['P', 'この項目は日本語の文章です。'],
    ['P', '列表外的中文段落。'],
  ]);
});

it('sizes whole columns by visible lines, including aligned and formatted cells', () => {
  const body = [
    '| ID | 负责人 | 涉及的功能模块 | 说明 | Notes |',
    '| --- | --- | --- | :---: | --- |',
    '| 1 | [小林](https://example.com/a/long/target/that/is/not/rendered) | 同步<br>备份<br>导出 | **同时编辑同一篇笔记时**，保留两个版本以便比较。 | `DocumentPreviewLayoutManager.resolveWidth` |',
    '| 2 |  | 文件同步状态 |  | Reopen the document to see the latest edits. |',
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rows = Array.from(doc.querySelectorAll('tr'));
  expect(doc.querySelector('table')?.dataset.mdWidths).toBe('2 4 8 23 24');
  expect(rows[1].cells[2].querySelectorAll('br')).toHaveLength(2);
  expect(rows[1].cells[3].style.textAlign).toBe('center');
  expect(rows[1].cells[3].hasAttribute('data-justify-cjk')).toBe(false);
});

it('bounds one very long token while preserving room for recurring prose and dates', () => {
  const body = [
    '| ID | 日期 | 描述 |', '| --- | --- | --- |',
    '| 01 | 2026-01-02 | 这段说明需要足够的空间，便于在阅读时快速找到对应的操作。 |',
    '| 02 | 2026-02-01 | 这段说明也比较长，不能让其他列的个别超长值占满整张表。 |',
    `| ${'a'.repeat(300)} | 2026-03-04 | 短说明 |`,
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const widths = doc.querySelector('table')!.dataset.mdWidths!.split(' ').map(Number);
  expect(widths[0]).toBeLessThan(widths[1]);
  expect(widths[1]).toBeGreaterThanOrEqual(6);
  expect(widths[2]).toBe(24);
  expect(doc.querySelector('tbody tr:last-child td')?.textContent).toBe('a'.repeat(300));
});

it('leaves raw tables with spanning cells to native layout', () => {
  const body = '<table><thead><tr><th colspan="2">Region</th></tr></thead><tbody><tr><td>A</td><td>B</td></tr></tbody></table>';
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  expect(html).not.toContain('data-md-widths');
  expect(html).toContain('colSpan="2"');
});

it('justifies long Han or kana table cells with no explicit column alignment', () => {
  const longText = '组织需求拆解调用，按确认计划分派任务，监测状态并生成提醒。';
  const body = [
    '| 角色 | 工作范围 | Notes | 明确右对齐 |',
    '| --- | --- | --- | ---: |',
    `| 业务拆解 | **${longText}** | English descriptions keep their regular word spacing. | ${longText} |`,
  ].join('\n');
  const html = renderToStaticMarkup(renderMarkdownBody(body, { componentMap: CM, sourceLineOffset: 0 }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const cells = Array.from(doc.querySelectorAll('td'));

  expect(cells.map(cell => cell.hasAttribute('data-justify-cjk'))).toEqual([false, true, false, false]);
  expect(cells[3].style.textAlign).toBe('right');
});

/**
 * Per-parse / whitespace-noise elements with no contract consumer (no
 * data-source-line, not blocks):
 *  - `style`: rehype-mathjax scoped styles — one per PARSE, so chunked
 *    renders carry one per chunk (full render: one for the whole doc).
 *  - `br`: root-level brs appear only via rehypeShowRawTags' sibling
 *    newline→br rule when an unknown element is spliced at root level;
 *    chunked parses lack the inter-block separator newline at chunk
 *    boundaries.
 */
const NOISE_TAGS = new Set(['style', 'br']);

type Entry =
  | { t: 'text'; v: string }
  | { t: 'gap'; h: number }
  | { t: 'el'; tag: string; line: number | undefined };

function parseGapHeight(styleHeight: unknown): number {
  const m = /calc\((\d+) \*/.exec(String(styleHeight ?? ''));
  return m ? Number(m[1]) : 0;
}

function describeChild(kid: unknown): Entry | null {
  if (kid == null || typeof kid === 'boolean') return null;
  if (typeof kid === 'string' || typeof kid === 'number') {
    // remark-rehype keeps the source newline between blocks as a root
    // whitespace text node; per-chunk parses don't see the separator. Pure
    // whitespace between block elements is layout-inert and invisible to
    // every consumer (children walks / querySelectorAll) — normalize out.
    if (/^\s*$/.test(String(kid))) return null;
    return { t: 'text', v: String(kid) };
  }
  if (!isValidElement(kid)) return null;
  const props: Record<string, unknown> = (kid.props ?? {}) as Record<string, unknown>;
  const cls = typeof props.className === 'string' ? props.className : '';
  const tag = typeof kid.type === 'string' ? kid.type : `comp:${String((kid.type as any)?.displayName ?? 'anon')}`;
  if (NOISE_TAGS.has(tag)) return null;
  if (cls.includes('md-blank-gap')) {
    const style = (props.style ?? {}) as Record<string, unknown>;
    return { t: 'gap', h: parseGapHeight(style.height) };
  }
  const line = props['data-source-line'];
  return { t: 'el', tag, line: line == null ? undefined : Number(line) };
}

function topLevel(el: React.ReactElement): Entry[] {
  const kids = (el.props as { children?: unknown }).children;
  const arr = Array.isArray(kids) ? kids : [kids];
  return arr.map(describeChild).filter((x): x is Entry => x != null);
}

/** Render a doc's FULL body — the reference sequence. */
function renderFull(body: string, fl: number, docTotal: number, sync: boolean): Entry[] {
  const opts: MarkdownPipelineOptions = {
    componentMap: CM,
    sourceLineOffset: fl,
    blankGap: sync ? { offset: fl, totalLines: docTotal } : undefined,
  };
  return topLevel(renderMarkdownBody(body, opts));
}

/** Render a doc chunk-by-chunk exactly like MarkdownPreview does. */
function renderChunked(body: string, fl: number, docTotal: number, sync: boolean): Entry[] {
  const { chunks } = chunkMarkdown(body);
  const out: Entry[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const isLast = i === chunks.length - 1;
    const prevEnd = i === 0 ? 0 : chunks[i - 1].startLine + chunks[i - 1].lineCount - 1;
    const gapOffset = i === 0 ? fl : -prevEnd;
    const totalLines = isLast ? Math.max(0, docTotal - fl - (i === 0 ? 0 : prevEnd)) : undefined;
    const padded = '\n'.repeat(c.startLine - 1) + c.text;
    out.push(...topLevel(renderMarkdownBody(padded, {
      componentMap: CM,
      sourceLineOffset: fl,
      blankGap: sync ? { offset: gapOffset, totalLines } : undefined,
    })));
  }
  return out;
}

function expectChunkedMatchesFull(md: string, mode: 'strict' | 'structure' = 'strict') {
  const { body, frontmatterLineCount: fl } = parseFrontmatter(md);
  const docTotal = md.split('\n').length;
  for (const sync of [true, false]) {
    const chunked = renderChunked(body, fl, docTotal, sync);
    const full = renderFull(body, fl, docTotal, sync);
    if (mode === 'structure') {
      // Drop gaps entirely; everything else (tags, data-source-line, text)
      // must still match 1:1 — no content may be dropped, duplicated or
      // re-stamped by chunking.
      const dropGaps = (s: Entry[]) => s.filter((e) => e.t !== 'gap');
      expect(dropGaps(chunked)).toEqual(dropGaps(full));
    } else {
      expect(chunked).toEqual(full);
    }
  }
}

describe('markdownPipeline chunk/full parity', () => {
  it('plain paragraphs with varying blank runs', () => {
    expectChunkedMatchesFull([
      'first para.',
      '',
      'second para spans',
      'two lines.',
      '',
      '',
      '',
      'third para after a triple blank.',
      '',
      'final.',
    ].join('\n'));
  });

  it('frontmatter + leading blanks', () => {
    expectChunkedMatchesFull([
      '---',
      'title: t',
      'tags: [a]',
      '---',
      '',
      'body starts here.',
      '',
      'more body.',
    ].join('\n'));
  });

  it('fenced code blocks (unclosed fence runs to EOF)', () => {
    expectChunkedMatchesFull([
      'para one.',
      '',
      '```js',
      'const a = 1;',
      '',
      'const b = 2; // blank INSIDE the fence must not split',
      '```',
      '',
      'para two.',
      '',
      '~~~',
      'tilde fence with ``` inside',
      '~~~',
      '',
      'para three.',
      '',
      '```',
      'unclosed fence runs to EOF',
      'still inside',
    ].join('\n'));
  });

  it('display math (open/close runs, $$ does not close $$$)', () => {
    // mjx-containers are unpositioned → STRUCTURE mode (see file header).
    expectChunkedMatchesFull([
      'para.',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      'para two.',
      '',
      '$$',
      'a + b',
      '',
      'blank inside math must not split',
      '$$$',
      '',
      'para three.',
      '',
      '$$',
      'unclosed math to EOF',
    ].join('\n'), 'structure');
  });

  it('loose lists + nested content', () => {
    expectChunkedMatchesFull([
      'intro.',
      '',
      '- item one',
      '',
      '  continuation of item one',
      '',
      '- item two',
      '  second line',
      '',
      'after list.',
      '',
      '1. ordered',
      '',
      '2. second',
      '',
      'after ordered.',
    ].join('\n'));
  });

  it('directives (container with inner fences + blanks)', () => {
    // With an empty component map the directive falls back to the
    // raw-tag display (unpositioned splices) → STRUCTURE mode.
    expectChunkedMatchesFull([
      'before.',
      '',
      '::::file-preview',
      '',
      'inner paragraph',
      '',
      '```',
      'code inside directive',
      '',
      'still inside',
      '```',
      '',
      '::::',
      '',
      'after directive.',
    ].join('\n'), 'structure');
  });

  it('headings, setext, hr, blockquote, tables', () => {
    expectChunkedMatchesFull([
      '# Heading',
      '',
      'setext heading',
      '===',
      '',
      '---',
      '',
      '> quote line',
      '>',
      '> quote continues',
      '',
      '| a | b |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '### Another heading',
      '',
      'done.',
    ].join('\n'));
  });

  it('raw HTML runs (pre/comment/tag-run)', () => {
    expectChunkedMatchesFull([
      'para.',
      '',
      '<div class="raw">',
      'inner line',
      '</div>',
      '',
      'para two.',
      '',
      '<pre>',
      'raw pre content',
      '</pre>',
      '',
      'para three.',
      '',
      '<!-- multi-line comment',
      '',
      'still comment',
      '-->',
      '',
      'after comment.',
    ].join('\n'));
  });

  it('trailing EOF blank lines (EOF gap parity)', () => {
    expectChunkedMatchesFull([
      'para.',
      '',
      'another.',
      '',
      '',
      '',
    ].join('\n'));
  });

  it('inline link + reference usage keeps parity when defs are local', () => {
    // Reference definitions render nothing (invisible to the gap plugin's
    // static arithmetic — full overcounts their lines) → STRUCTURE mode.
    expectChunkedMatchesFull([
      'para with [link](https://x.dev) and [ref] usage.',
      '',
      '[ref]: https://ref.dev',
      '',
      'next para uses [ref] after the def.',
    ].join('\n'), 'structure');
  });

  it('kitchen-sink doc (every construct interleaved)', () => {
    // Contains display math + raw runs → STRUCTURE mode.
    expectChunkedMatchesFull([
      '---',
      'title: kitchen sink',
      '---',
      '',
      '# Top',
      '',
      'intro para **bold** with `code` and $inline math$.',
      '',
      '```ts',
      'const x: number = 1; // fence',
      '',
      'const y = 2;',
      '```',
      '',
      '$$',
      'block math',
      '$$',
      '',
      '- list a',
      '',
      '- list b',
      '',
      '> quote',
      '',
      '<div>',
      'raw run',
      '</div>',
      '',
      '<!-- comment',
      '',
      'end -->',
      '',
      'tail para.',
      '',
      '',
    ].join('\n'), 'structure');
  });

  it('every chunk boundary is a real boundary (no dropped/dup lines)', () => {
    // Chunks must TILE the body exactly: every line is either inside one
    // chunk's text or a declared inter-chunk blank (blankLinesAfter).
    const body = Array.from({ length: 60 }, (_, i) =>
      i % 3 === 0 ? `# h ${i}` : i % 3 === 1 ? `para ${i}\ncont ${i}` : `- item ${i}\n- item ${i}b`,
    ).join('\n\n');
    const srcLines = body.split('\n');
    const total = srcLines.length;
    const { chunks } = chunkMarkdown(body);
    const covered = new Array<boolean>(total).fill(false);
    for (const c of chunks) {
      const textLines = c.text.split('\n');
      expect(textLines.length).toBe(c.lineCount);
      for (let k = 0; k < textLines.length; k++) {
        const idx = c.startLine - 1 + k;
        expect(idx).toBeLessThan(total);
        expect(covered[idx]).toBe(false); // no overlap between chunks
        covered[idx] = true;
        expect(srcLines[idx]).toBe(textLines[k]); // exact source text
      }
    }
    let blankSum = 0;
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1];
      const prevEnd = prev.startLine + prev.lineCount - 1; // 1-based last line
      const blanks = chunks[i].startLine - prevEnd - 1;
      expect(blanks).toBe(prev.blankLinesAfter);
      blankSum += blanks;
      for (let k = 0; k < blanks; k++) {
        expect(srcLines[prevEnd + k]).toBe(''); // declared gaps are blank lines
        expect(covered[prevEnd + k]).toBe(false);
      }
    }
    // Trailing blanks after the last chunk are its blankLinesAfter.
    blankSum += chunks[chunks.length - 1].blankLinesAfter;
    // Complete tiling: content lines + gap lines = the whole body.
    expect(covered.filter(Boolean).length + blankSum).toBe(total);
  });
});

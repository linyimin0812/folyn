// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  collectTextIndex,
  offsetForBoundary,
  rangeFromOffsets,
  rangeToOffsets,
} from './domAnchor';

describe('comment DOM text anchoring', () => {
  it('joins text across inline tags and skips comment UI / scripts', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<p>保留 <strong>7 天</strong>，然后</p><script>no</script><div data-folyn-comments-ui=""><button>评论</button></div><p>第二段</p>';
    const index = collectTextIndex(root);
    expect(index.text).toBe('保留 7 天，然后第二段');
    expect(index.text).not.toContain('评论');
    expect(index.text).not.toContain('no');
  });

  it('maps DOM ranges to text offsets across elements', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>保留 <strong>7 天</strong>，然后</p><p>第二段</p>';
    const index = collectTextIndex(root);
    const startNode = root.querySelector('strong')!.firstChild!;
    const range = document.createRange();
    range.setStart(startNode, 0);
    range.setEnd(startNode, 3);
    expect(rangeToOffsets(index, range)).toEqual({ start: 3, end: 6 });
    expect(index.text.slice(3, 6)).toBe('7 天');
  });

  it('maps text offsets back to a DOM Range', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>第一段保留 7 天</p><p>第二段</p>';
    const index = collectTextIndex(root);
    const start = index.text.indexOf('7 天');
    const range = rangeFromOffsets(index, start, start + 3);
    expect(range).not.toBeNull();
    expect(range!.toString()).toBe('7 天');
  });

  it('maps element-boundary offsets', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>abc</p><p>def</p>';
    const index = collectTextIndex(root);
    const rootOffset = offsetForBoundary(index, root, 1);
    expect(rootOffset).toBe(3);
  });

  it('keeps table delimiters inside a quote and maps it back after editing a preceding cell', () => {
    const root = document.createElement('div');
    root.innerHTML = '<table><tr><td>A</td><td><b>审核</b></td><td>3 天</td><td>B</td></tr></table>';
    const row = root.querySelector('tr')!;
    const range = document.createRange();
    range.setStart(row, 1);
    range.setEnd(row, 3);
    const index = collectTextIndex(root);
    const { start, end } = rangeToOffsets(index, range)!;
    const quote = index.text.slice(start, end);
    expect(quote).toBe('审核\t3 天');
    expect(rangeFromOffsets(index, end, end + 1)).toBeNull();
    row.cells[0].textContent = '前面的内容变长了';
    const edited = collectTextIndex(root);
    const next = edited.text.indexOf(quote);
    const restored = rangeFromOffsets(edited, next, next + quote.length)!;
    expect(restored.toString()).toBe('审核3 天');
    expect(rangeToOffsets(edited, restored)).toEqual({ start: next, end: next + quote.length });
  });
});

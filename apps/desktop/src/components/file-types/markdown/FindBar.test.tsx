// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { createElement } from 'react';
import { FindBar } from './FindBar';

// The jump machinery (reveal + scroll + far-chunk mount watch) is covered by
// headingNav's own tests; the bar only delegates navigation to the host.
const onNavigate = vi.fn();
const onMatchesChange = vi.fn();

const CONTENT = [
  '# 标题一',       // 1
  '苹果第一',       // 2
  '苹果第二',       // 3
  '香蕉',          // 4
  ':::collapsible 折叠',  // 5
  '苹果隐藏',       // 6
  ':::',           // 7
].join('\n');

function mount(onClose = vi.fn()) {
  const utils = render(createElement(FindBar, { content: CONTENT, tabId: 'test-tab', onNavigate, onMatchesChange, onClose }));
  return { ...utils, onClose };
}

function type(input: HTMLInputElement, text: string) {
  fireEvent.change(input, { target: { value: text } });
}

describe('FindBar', () => {
  beforeEach(() => { onNavigate.mockClear(); onMatchesChange.mockClear(); });
  // No vitest globals: RTL auto-cleanup never registers — unmount explicitly
  // or a leftover document-level Esc listener eats the next test's Esc.
  afterEach(cleanup);

  it('renders empty until a query is typed, then shows count and results', async () => {
    const { container } = mount();
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    // Fresh open (empty query): the count span must NOT be in the DOM —
    // even a zero-width span would add a flex gap next to the input
    // (regression guard for the ⌘F fresh-open blank-strip feedback).
    expect(container.querySelector('.md-find-count')).toBeNull();
    expect(container.querySelector('.md-find-results')).toBeNull();
    type(input, '苹果');
    // first keystroke mounts the count (0/0 during the debounce, then the
    // real count) — never blank again while a query exists
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    const count = container.querySelector('.md-find-count');
    expect(count).not.toBeNull();
    expect(count!.textContent).toContain('3');
  });

  // Per-tab query persistence interplay: the bar can re-mount with the
  // tab's stored query as initialQuery (mode toggle away/back, version
  // history show/hide — findUiStore.openByTab stays true through those, so
  // the bar re-opens instead of starting fresh). query AND debounced are
  // both seeded, so the count must mount on the FIRST render with the real
  // result (never a blank span) — and a restored query that no longer
  // matches still mounts, as 0/0.
  it('re-mount with a restored initialQuery mounts the count immediately', () => {
    const hit = render(createElement(FindBar, {
      content: CONTENT, tabId: 'persist-tab', initialQuery: '苹果', onNavigate, onMatchesChange, onClose: vi.fn(),
    }));
    expect(hit.container.querySelector('.md-find-count')!.textContent).toBe('1/3');
    hit.unmount();
    const miss = render(createElement(FindBar, {
      content: CONTENT, tabId: 'persist-tab', initialQuery: '不存在的词', onNavigate, onMatchesChange, onClose: vi.fn(),
    }));
    expect(miss.container.querySelector('.md-find-count')!.textContent).toBe('0/0');
  });

  it('shows section / container context per result', async () => {
    const { container } = mount();
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果隐藏');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(1));
    const ctx = container.querySelector('.md-find-ctx')!.textContent;
    expect(ctx).toContain('标题一');
    expect(ctx).toContain('折叠 · 折叠');
    expect(ctx).toContain('6 行');
    expect(ctx).toContain('含隐藏组件');
    // the match itself is highlighted via <mark>
    expect(container.querySelector('.md-find-line mark')!.textContent).toBe('苹果隐藏');
  });

  // docKind='text' (code / plain-text files opened in the shell editor):
  // findInDoc's heading/container context is always empty for non-markdown
  // text, so the markdown breadcrumb would misleadingly read 「文档开头」 on
  // every row — the context degrades to just the line number, with no ·
  // separator and no hidden-container note, even when the text happens to
  // contain directive-looking lines (findInDoc still parses them as spans).
  it('docKind="text" shows only the line number as result context', async () => {
    const text = [
      ':::collapsible 看起来像指令',  // 1 — directive-looking; parsed as a span
      '配置 apple',                  // 2 — inside it → inHiddenContainer
      ':::',                         // 3 — closes it
      '日志 apple',                  // 4 — plain line, no heading above
    ].join('\n');
    const { container } = render(createElement(FindBar, {
      content: text, tabId: 'text-tab', docKind: 'text', onNavigate, onMatchesChange, onClose: vi.fn(),
    }));
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, 'apple');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(2));
    const ctxs = Array.from(container.querySelectorAll('.md-find-ctx')).map((el) => el.textContent);
    expect(ctxs).toEqual(['2 行', '4 行']);
  });

  // Contrast: the SAME content without docKind keeps the markdown breadcrumb
  // (「文档开头」, container labels, hidden-container note) — the prop, not
  // the content, is what switches the row rendering.
  it('default docKind keeps the markdown breadcrumb on the same content', async () => {
    const text = [
      ':::collapsible 看起来像指令',
      '配置 apple',
      ':::',
      '日志 apple',
    ].join('\n');
    const { container } = render(createElement(FindBar, {
      content: text, tabId: 'md-tab', onNavigate, onMatchesChange, onClose: vi.fn(),
    }));
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, 'apple');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(2));
    const ctxs = Array.from(container.querySelectorAll('.md-find-ctx')).map((el) => el.textContent);
    expect(ctxs[0]).toBe('文档开头 › 折叠 · 看起来像指令 · 2 行 · 含隐藏组件');
    expect(ctxs[1]).toBe('文档开头 · 4 行');
  });

  // Enter COMMITS (user feedback round 3): jump to the CURRENT match and
  // close — it must NOT step to the next one. Stepping stays on ↑/↓,
  // Shift+Enter (prev), and the prev/next buttons.
  it('Enter commits: jumps to the CURRENT match and closes, without stepping', async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    // first match auto-jumped at index 0 — Enter must land there (line 2),
    // not step to the second match (line 3)
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenLastCalledWith(2, { colStart: 0, colEnd: 2 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Enter after stepping commits to the stepped-to (current) match and closes', async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    fireEvent.keyDown(input, { key: 'ArrowDown' }); // step to match 2 → line 3
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavigate).toHaveBeenLastCalledWith(3, { colStart: 0, colEnd: 2 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // IME composition (pinyin query entry — the placeholder is Chinese): the
  // Enter that CONFIRMS a composition must not commit (jump + close would
  // destroy the in-progress query), and arrows during composition belong to
  // the IME candidate list, not the result stepping. Same guard as
  // ChatInputBox / AskView: WebKit fires composition keydowns with
  // isComposing=false but keyCode 229, so both are exercised.
  it('Enter confirming an IME composition does not commit — the bar stays open', async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'ArrowDown', keyCode: 229 });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('.md-find-count')!.textContent).toContain('1/3');
    // once the composition has ended, a plain Enter commits as usual
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavigate).toHaveBeenLastCalledWith(2, { colStart: 0, colEnd: 2 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Enter with a query that has no matches dismisses: close without a jump', async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '不存在的词');
    await waitFor(() => expect(container.querySelector('.md-find-empty')).not.toBeNull());
    onNavigate.mockClear();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // Debounce flush: type and press Enter WITHOUT the 120ms debounce having
  // flushed — Enter must resolve the LIVE query (findInDoc on the final
  // keystrokes), not the stale debounced matches. fireEvent.change and
  // fireEvent.keyDown are adjacent synchronous statements, so no timer can
  // fire between them: `matches`/`index` still reflect the OLD query while
  // `query` holds the final one. (No fake timers needed — the debounce is
  // real and simply hasn't elapsed.)
  it("Enter before the debounce flushes lands on the FINAL query's match", async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    // retype within the debounce window — matches/index are still 苹果's
    type(input, '香蕉');
    fireEvent.keyDown(input, { key: 'Enter' });
    // line 4 is 香蕉's only match; the stale query's first match is line 2
    expect(onNavigate).toHaveBeenLastCalledWith(4, { colStart: 0, colEnd: 2 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Shift+Enter still steps to the previous match without closing', async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    // index 0 → Shift+Enter wraps to the LAST match (line 6, in the collapsible)
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onNavigate).toHaveBeenLastCalledWith(6, { colStart: 0, colEnd: 2 });
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('.md-find-count')!.textContent).toContain('3/3');
  });

  // Row CLICK previews (jump, bar stays open — multi-result browsing);
  // Enter on the focused row COMMITS: jump + close.
  it('result-row Enter jumps to that row and closes; a click alone does not close', async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    const items = Array.from(container.querySelectorAll('.md-find-item')) as HTMLElement[];
    fireEvent.click(items[2]); // line 6, inside the collapsible — preview only
    expect(onNavigate).toHaveBeenLastCalledWith(6, { colStart: 0, colEnd: 2 });
    expect(items[2].classList.contains('is-current')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    onNavigate.mockClear();
    fireEvent.keyDown(items[2], { key: 'Enter' });
    expect(onNavigate).toHaveBeenLastCalledWith(6, { colStart: 0, colEnd: 2 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ArrowDown/ArrowUp step the same way', async () => {
    const { container } = mount();
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(onNavigate).toHaveBeenLastCalledWith(3, { colStart: 0, colEnd: 2 });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onNavigate).toHaveBeenLastCalledWith(2, { colStart: 0, colEnd: 2 });
  });

  it('clicking a result jumps to it and marks it current', async () => {
    const { container } = mount();
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(container.querySelectorAll('.md-find-item').length).toBe(3));
    onNavigate.mockClear();
    const items = Array.from(container.querySelectorAll('.md-find-item')) as HTMLElement[];
    fireEvent.click(items[2]); // line 6, inside the collapsible
    expect(onNavigate).toHaveBeenLastCalledWith(6, { colStart: 0, colEnd: 2 });
    expect(items[2].classList.contains('is-current')).toBe(true);
    expect(container.querySelector('.md-find-count')!.textContent).toContain('3/3');
  });

  it('Esc closes via the document capture handler and stops propagation', async () => {
    const onClose = vi.fn();
    const { container } = mount(onClose);
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    const alsoFired = vi.fn();
    document.addEventListener('keydown', alsoFired);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
    });
    // capture handler on document runs before the input's bubble, closes the
    // bar, and swallows the event — a sibling document listener never fires.
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(alsoFired).not.toHaveBeenCalled();
    document.removeEventListener('keydown', alsoFired);
  });

  it('shows 无匹配 for a query that misses', async () => {
    const { container } = mount();
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '不存在的词');
    await waitFor(() => expect(container.querySelector('.md-find-empty')).not.toBeNull());
    expect(container.querySelector('.md-find-results')).toBeNull();
    // a query with no matches still shows the mounted count as 0/0
    expect(container.querySelector('.md-find-count')!.textContent).toBe('0/0');
  });

  // ⌘F editor mirror: the bar reports matches + current index (marks for
  // CodeMirror decorations), and clears (null) when unmounted or when
  // nothing matches.
  it('onMatchesChange reports marks with the current flag, then null when the query misses', async () => {
    const { container } = mount();
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => {
      const last = onMatchesChange.mock.calls.at(-1)![0];
      expect(Array.isArray(last) && (last as unknown[]).length === 3).toBe(true);
    });
    const last = onMatchesChange.mock.calls.at(-1)![0] as Array<{ line: number; current: boolean }>;
    expect(last).toHaveLength(3);
    expect(last.map((m) => m.line)).toEqual([2, 3, 6]);
    expect(last[0].current).toBe(true);
    expect(last.slice(1).every((m) => !m.current)).toBe(true);
    // step to the second match — current moves (Enter no longer steps,
    // it commits and closes)
    onMatchesChange.mockClear();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    await waitFor(() => expect(onMatchesChange).toHaveBeenCalled());
    const stepped = onMatchesChange.mock.calls.at(-1)![0] as Array<{ line: number; current: boolean }>;
    expect(stepped[1].current).toBe(true);
    expect(stepped[0].current).toBe(false);
  });

  it('onMatchesChange clears (null) on unmount so no stale editor highlight survives', async () => {
    const { unmount, container } = mount();
    const input = container.querySelector('.md-find-input') as HTMLInputElement;
    type(input, '苹果');
    await waitFor(() => expect(onMatchesChange).toHaveBeenCalled());
    unmount();
    expect(onMatchesChange.mock.calls.at(-1)![0]).toBeNull();
  });
});

// local act import — jsdom needs it for state flushes after native dispatch
import { act } from 'react';

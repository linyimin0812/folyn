import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// jsdom 没有 CSS Custom Highlight API —— 注入假实现（模块在调用时
// feature-detect，注入后走真实代码路径）。
class FakeHighlight {
  ranges: Range[];
  constructor(...rs: Range[]) { this.ranges = rs; }
}
const highlightsMap = new Map<string, FakeHighlight>();
vi.stubGlobal('Highlight', FakeHighlight);
vi.stubGlobal('CSS', { highlights: highlightsMap });

import { applyPreviewFindMarks, clearPreviewFindMarks } from './previewFindMarks';

let root: HTMLDivElement;

beforeEach(() => {
  highlightsMap.clear();
  root = document.createElement('div');
  root.className = 'md-preview';
  document.body.appendChild(root);
});

afterEach(() => {
  root.remove();
});

describe('applyPreviewFindMarks — 预览侧词级查找高亮（Range 注册）', () => {
  it('每个命中片段注册一个 Range（大小写不敏感），DOM 不被改写', () => {
    root.innerHTML = '<p>Folyn makes notes. folyn rocks!</p>';
    const count = applyPreviewFindMarks(root, 'folyn');
    expect(count).toBe(2);
    const hl = highlightsMap.get('md-find');
    expect(hl).toBeDefined();
    expect(hl!.ranges.map((r) => r.toString())).toEqual(['Folyn', 'folyn']);
    // 关键约束：DOM 无 mutation（React 管理的文本节点保持单节点）
    expect(root.querySelector('p')!.childNodes).toHaveLength(1);
    expect(root.querySelector('mark')).toBeNull();
    expect(root.textContent).toBe('Folyn makes notes. folyn rocks!');
  });

  it('同一文本节点内多次出现全部注册', () => {
    root.innerHTML = '<p>ab ab ab ab</p>';
    const count = applyPreviewFindMarks(root, 'ab');
    expect(count).toBe(4);
    expect(highlightsMap.get('md-find')!.ranges).toHaveLength(4);
    expect(root.textContent).toBe('ab ab ab ab');
  });

  it('跳过 script/style；只标记含命中的文本节点', () => {
    root.innerHTML = '<div><style>.hit{}</style><p>hit</p><p>miss</p><script>hit</script></div>';
    const count = applyPreviewFindMarks(root, 'hit');
    expect(count).toBe(1);
    expect(highlightsMap.get('md-find')!.ranges[0].toString()).toBe('hit');
  });

  it('空文本 / 纯空白返回 0 且不注册', () => {
    root.innerHTML = '<p>x</p>';
    expect(applyPreviewFindMarks(root, '')).toBe(0);
    expect(applyPreviewFindMarks(root, '   ')).toBe(0);
    expect(highlightsMap.has('md-find')).toBe(false);
  });

  it('幂等：重复调用同一查询，range 数不翻倍（先清后设）', () => {
    root.innerHTML = '<p>ab</p>';
    applyPreviewFindMarks(root, 'ab');
    const again = applyPreviewFindMarks(root, 'ab');
    expect(again).toBe(1);
    expect(highlightsMap.get('md-find')!.ranges).toHaveLength(1);
  });

  it('无命中 → 0 且不注册', () => {
    root.innerHTML = '<p>zzz</p>';
    expect(applyPreviewFindMarks(root, 'yy')).toBe(0);
    expect(highlightsMap.has('md-find')).toBe(false);
  });

  it('上限 MAX_RANGES=800：超长文档截断', () => {
    const para = document.createElement('p');
    para.textContent = 'x'.repeat(2000);
    root.appendChild(para);
    const count = applyPreviewFindMarks(root, 'x');
    expect(count).toBe(800);
  });

  it('环境不支持（无 CSS.highlights）→ 0，无异常', () => {
    const saved = (globalThis as { CSS?: unknown }).CSS;
    (globalThis as { CSS?: unknown }).CSS = {};
    try {
      expect(applyPreviewFindMarks(root, 'ab')).toBe(0);
    } finally {
      (globalThis as { CSS?: unknown }).CSS = saved;
    }
  });
});

describe('clearPreviewFindMarks — 属主语义', () => {
  it('设置方清除：注销 registry key', () => {
    root.innerHTML = '<p>ab</p>';
    applyPreviewFindMarks(root, 'ab');
    expect(highlightsMap.has('md-find')).toBe(true);
    clearPreviewFindMarks(root);
    expect(highlightsMap.has('md-find')).toBe(false);
  });

  it('parked pane（另一个 root）clear 不会误清活动 pane 的高亮', () => {
    root.innerHTML = '<p>ab</p>';
    const parked = document.createElement('div');
    parked.innerHTML = '<p>zz</p>';
    document.body.appendChild(parked);
    applyPreviewFindMarks(root, 'ab');
    clearPreviewFindMarks(parked); // parked pane 例行 null 路径
    expect(highlightsMap.has('md-find')).toBe(true);
    clearPreviewFindMarks(root);
    expect(highlightsMap.has('md-find')).toBe(false);
    parked.remove();
  });

  it('无高亮时幂等', () => {
    expect(() => clearPreviewFindMarks(root)).not.toThrow();
    expect(highlightsMap.has('md-find')).toBe(false);
  });
});

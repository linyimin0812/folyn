/**
 * 预览侧 ⌘F 词级高亮（用户反馈：搜索时不要高亮整块，只高亮命中的词）。
 *
 * 编辑器侧由 FindBar marks → CodeMirror decoration 完成；预览侧是渲染后
 * 的 DOM，markdown 被变换过没有源文本映射，所以走浏览器原生 ⌘F 语义：
 * 大小写不敏感匹配（与 findInDoc 默认一致），把命中片段注册为
 * CSS Custom Highlight（::highlight(md-find)）。
 *
 * 为什么是 Highlight API 而不是包 <mark>：预览 DOM 归 React 管，直接
 * splitText/插元素会在 React 后续 patch 同一文本节点时留下重复残留
 * （查找开着同时编辑文档是常态）。Range 只读不写 DOM，React 重渲染/
 * 分块挂载后由 MarkdownPreview 的 effect 重跑即可。
 *
 * 设计约束：
 *  - 全局唯一 registry key：FindBar 一个 WorkArea 只有一条，展示中的
 *    预览 pane 只有一个（parked pane 收到的 findText 恒为 null）。
 *  - clear 有属主检查：parked pane（findText=null）不能把活动 pane 的
 *    高亮清掉（layout effect 按子树顺序跑，后跑的 null-pane 会误清）。
 *  - 分块卸载 → Range 悬空 → 不渲染，mountVersion 变化时 effect 重跑
 *    重建，与 pendingFindLine 的 mount-then-walk 同一节奏。
 *  - 不支持 CSS Custom Highlight 的老 webview 返回 0（搜索跳转照常，
 *    只是预览无词级着色）。
 */

const HIGHLIGHT_KEY = 'md-find';
const MAX_RANGES = 800;

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT']);

/** 当前持有高亮的预览根（防止 parked pane 误清活动 pane 的高亮）。 */
let highlightOwner: WeakRef<ParentNode> | null = null;

function supportsHighlight(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.highlights !== 'undefined' &&
    typeof Highlight !== 'undefined'
  );
}

/**
 * 清除预览查找高亮。属主检查：只有「设置高亮的 pane」（或其 DOM 已
 * 回收）才真正清除——parked pane 的例行 clear 不影响活动 pane。
 */
export function clearPreviewFindMarks(root: ParentNode): void {
  if (highlightOwner) {
    const owner = highlightOwner.deref();
    if (owner && owner !== root) return;
  }
  highlightOwner = null;
  if (typeof CSS !== 'undefined' && typeof CSS.highlights !== 'undefined') {
    CSS.highlights.delete(HIGHLIGHT_KEY);
  }
}

/**
 * 在 root 内标记 text 的所有出现（大小写不敏感），注册为全局
 * ::highlight(md-find)。幂等（先清后设）；返回标记数。空文本/环境
 * 不支持返回 0。
 */
export function applyPreviewFindMarks(root: ParentNode, text: string): number {
  clearPreviewFindMarks(root);
  const needle = text.trim();
  if (!needle || !supportsHighlight()) return 0;
  const lower = needle.toLowerCase();

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      const value = node.nodeValue;
      if (!value || !value.toLowerCase().includes(lower)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const ranges: Range[] = [];
  let current: Node | null;
  while ((current = walker.nextNode()) !== null && ranges.length < MAX_RANGES) {
    const node = current as Text;
    const value = node.nodeValue;
    if (!value) continue;
    const hay = value.toLowerCase();
    let i = hay.indexOf(lower);
    while (i !== -1 && ranges.length < MAX_RANGES) {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + needle.length);
      ranges.push(range);
      i = hay.indexOf(lower, i + needle.length);
    }
  }
  if (ranges.length === 0) return 0;

  CSS.highlights.set(HIGHLIGHT_KEY, new Highlight(...ranges));
  highlightOwner = new WeakRef(root);
  return ranges.length;
}

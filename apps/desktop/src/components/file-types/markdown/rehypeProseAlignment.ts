import type rehypeRaw from 'rehype-raw';

type Root = Parameters<ReturnType<typeof rehypeRaw>>[0];
type Element = Extract<Root['children'][number], { type: 'element' }>;

const INLINE_TAGS = new Set([
  'a', 'b', 'br', 'code', 'del', 'em', 'i', 'img', 'input', 'kbd', 'mark',
  's', 'span', 'strong', 'sub', 'sup', 'u',
]);

function readInlineText(children: Element['children']): string | null {
  let text = '';
  for (const child of children) {
    if (child.type === 'text') text += child.value;
    if (child.type !== 'element') continue;
    if (!INLINE_TAGS.has(child.tagName)) return null;
    const inlineText = readInlineText(child.children);
    if (inlineText === null) return null;
    text += inlineText;
  }
  return text;
}

function markProse(element: Element) {
  const prose = element.tagName === 'li'
    ? element.children.filter(child => child.type !== 'element' || (child.tagName !== 'ul' && child.tagName !== 'ol'))
    : element.children;
  const text = readInlineText(prose);
  if (!text) return;
  const hanOrKana = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;
  // Short table labels can wrap in narrow columns without stretching their character spacing.
  const minimum = element.tagName === 'td' ? 16 : 1;
  if (hanOrKana < minimum) return;
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  // Require a clear majority so isolated characters in other prose do not affect spacing.
  if (hanOrKana * 3 >= letters * 2) element.properties['data-justify-cjk'] = '';
}

/** Mark list prose and unaligned table descriptions by their own writing system. */
export function rehypeProseAlignment() {
  function visit(parent: Root | Element) {
    for (const child of parent.children) {
      if (child.type !== 'element') continue;
      const listParagraph = child.tagName === 'p' && parent.type === 'element' && parent.tagName === 'li';
      const defaultAlignedCell = child.tagName === 'td' && child.properties.align == null;
      if (child.tagName === 'li' || listParagraph || defaultAlignedCell) markProse(child);
      visit(child);
    }
  }
  return visit;
}

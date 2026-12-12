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
  // Latin product names take several letters. Keep a stricter threshold in narrow cells.
  const justify = element.tagName === 'td' ? hanOrKana * 3 >= letters * 2 : hanOrKana * 2 > letters;
  if (justify) element.properties['data-justify-cjk'] = '';
}

// WebKit can treat a whole list like `.png`、`.jpg`、`.svg` as one word.
// Allow a wrap after the separator without adding characters to copied text.
function allowCodeListBreaks(element: Element) {
  const { children } = element;
  for (let i = children.length - 1; i > 0; i--) {
    const item = children[i];
    const before = children[i - 1];
    if (item.type === 'element' && item.tagName === 'code' &&
        before.type === 'text' && /[、，,；;]\s*$/u.test(before.value)) {
      children.splice(i, 0, { type: 'element', tagName: 'wbr', properties: {}, children: [] });
    }
  }
}

/** Use the writing system of each block, independent of the UI language. */
export function rehypeProseAlignment() {
  function visit(parent: Root | Element) {
    // Synced program output relies on literal spaces for column alignment.
    if (parent.type === 'element' && parent.tagName === 'blockquote' &&
        Array.isArray(parent.properties.className) && parent.properties.className.includes('run-result')) return;
    for (const child of parent.children) {
      if (child.type !== 'element') continue;
      const paragraph = child.tagName === 'p' && child.properties.align == null &&
        (parent.type === 'root' || parent.tagName === 'li' || parent.tagName === 'blockquote') &&
        !(Array.isArray(child.properties.className) && child.properties.className.includes('md-raw-tag-block'));
      const defaultAlignedCell = child.tagName === 'td' && child.properties.align == null;
      if (child.tagName === 'li' || paragraph || defaultAlignedCell) markProse(child);
      if (child.tagName === 'p' || child.tagName === 'li' || child.tagName === 'td') allowCodeListBreaks(child);
      visit(child);
    }
  }
  return visit;
}

import { describe, it, expect } from 'vitest';
import {
  detectMarkdownPaste,
  detectYamlFrontmatter,
  stripYamlFrontmatter,
} from './markdownPasteDetect';

// ── detectMarkdownPaste: block-level signals (any ONE suffices) ───────────

describe('detectMarkdownPaste block signals', () => {
  it('detects an ATX heading anywhere in the text, not just the first line', () => {
    const prose = 'This document opens with an ordinary paragraph of prose.\n';
    expect(detectMarkdownPaste(`${prose}# A heading further down`).markdownLike).toBe(true);
  });

  it('detects an ATX heading with leading spaces (up to three)', () => {
    expect(detectMarkdownPaste('   ## sub').markdownLike).toBe(true);
  });

  it('detects h1 through h6', () => {
    for (const level of ['##', '###', '####', '#####', '######']) {
      expect(detectMarkdownPaste(`${level} heading`).markdownLike).toBe(true);
    }
  });

  it('detects a fenced code block (``` and ~~~)', () => {
    expect(detectMarkdownPaste('```\ncode\n```').markdownLike).toBe(true);
    expect(detectMarkdownPaste('~~~js\nvar x = 1\n~~~').markdownLike).toBe(true);
  });

  it('an unclosed fence is still a signal (the opener suffices)', () => {
    expect(detectMarkdownPaste('```\n# interior line').markdownLike).toBe(true);
  });

  it('detects bullet lists (-, *, +)', () => {
    expect(detectMarkdownPaste('- item one\n- item two').markdownLike).toBe(true);
    expect(detectMarkdownPaste('* item one').markdownLike).toBe(true);
    expect(detectMarkdownPaste('+ item one').markdownLike).toBe(true);
  });

  it('detects ordered lists (1. and 1))', () => {
    expect(detectMarkdownPaste('1. first\n2. second').markdownLike).toBe(true);
    expect(detectMarkdownPaste('1) first').markdownLike).toBe(true);
  });

  it('detects task lists', () => {
    expect(detectMarkdownPaste('- [ ] todo\n- [x] done').markdownLike).toBe(true);
  });

  it('detects blockquotes', () => {
    expect(detectMarkdownPaste('> quoted text').markdownLike).toBe(true);
  });

  it('detects thematic breaks (---, ***, ___, - - -)', () => {
    expect(detectMarkdownPaste('above\n\n---\n\nbelow').markdownLike).toBe(true);
    expect(detectMarkdownPaste('***').markdownLike).toBe(true);
    expect(detectMarkdownPaste('___').markdownLike).toBe(true);
    expect(detectMarkdownPaste('- - -').markdownLike).toBe(true);
  });

  it('tolerates CRLF line endings (Windows clipboards)', () => {
    expect(detectMarkdownPaste('above\r\n\r\n---\r\n\r\nbelow').markdownLike).toBe(true);
    expect(detectMarkdownPaste('Title\r\n===').markdownLike).toBe(true);
    expect(detectMarkdownPaste('- one\r\n- two').markdownLike).toBe(true);
  });

  it('detects a setext underline (=== under a paragraph)', () => {
    expect(detectMarkdownPaste('Title\n===').markdownLike).toBe(true);
  });

  it('does not treat a bare === line (no paragraph above) as a signal', () => {
    expect(detectMarkdownPaste('===').markdownLike).toBe(false);
    expect(detectMarkdownPaste('\n===').markdownLike).toBe(false);
  });

  it('a markdown table (| pipes) alone is NOT markdown-like for this heuristic', () => {
    // Table-structured plain text is consumed by the MarkdownTablePaste flow
    // before this plugin; the generic detector deliberately stays quiet so
    // the two flows never both claim a table clipboard.
    expect(detectMarkdownPaste('| A | B |\n| --- | --- |\n| 1 | 2 |').markdownLike).toBe(false);
  });
});

// ── detectMarkdownPaste: inline signals (≥2 required) ─────────────────────

describe('detectMarkdownPaste inline signals', () => {
  it('two inline signals trigger', () => {
    expect(detectMarkdownPaste('text with **bold** and `code`').markdownLike).toBe(true);
    expect(detectMarkdownPaste('a **b** and _c_').markdownLike).toBe(true);
    expect(detectMarkdownPaste('see [a](https://x.com) and [b](https://y.com)').markdownLike).toBe(true);
  });

  it('a single inline signal does NOT trigger', () => {
    expect(detectMarkdownPaste('this is **important** only').markdownLike).toBe(false);
    expect(detectMarkdownPaste('one `code` span only').markdownLike).toBe(false);
    expect(detectMarkdownPaste('a single [link](https://x.com) only').markdownLike).toBe(false);
  });

  it('prose with stray emphasis punctuation does NOT trigger', () => {
    expect(detectMarkdownPaste('Use * to emphasize things.').markdownLike).toBe(false);
    expect(detectMarkdownPaste('a * b * c * d').markdownLike).toBe(false);
    expect(detectMarkdownPaste('5 * 3 = 15\n4 * 2 = 8').markdownLike).toBe(false);
    expect(detectMarkdownPaste('use ** to mark bold').markdownLike).toBe(false);
    expect(detectMarkdownPaste('value_set_1 and value_set_2').markdownLike).toBe(false);
    expect(detectMarkdownPaste('snake_case_variable_name').markdownLike).toBe(false);
  });

  it('prose with mid-sentence # does NOT trigger', () => {
    expect(detectMarkdownPaste('Use # for headings in markdown.').markdownLike).toBe(false);
    expect(detectMarkdownPaste('fixed issue #123 yesterday').markdownLike).toBe(false);
    expect(detectMarkdownPaste('C# and F# are languages').markdownLike).toBe(false);
  });

  it('decimal numbers and versions do NOT trigger list detection', () => {
    expect(detectMarkdownPaste('3.14 is pi').markdownLike).toBe(false);
    expect(detectMarkdownPaste('version 2.7.18 of Python').markdownLike).toBe(false);
  });

  it('emphasis markers inside a code span do not double-count', () => {
    // `a **b** c` counts as ONE code signal, not code+bold — stays under the
    // ≥2 threshold.
    expect(detectMarkdownPaste('run `a **b** c` now').markdownLike).toBe(false);
  });

  it('plain prose and empty text never trigger', () => {
    expect(detectMarkdownPaste('Hello world, this is a normal sentence.').markdownLike).toBe(false);
    expect(detectMarkdownPaste('The answer is 42.\nAnd more prose.').markdownLike).toBe(false);
    expect(detectMarkdownPaste('').markdownLike).toBe(false);
    expect(detectMarkdownPaste('   \n  ').markdownLike).toBe(false);
  });
});

// ── frontmatter ────────────────────────────────────────────────────────────

describe('detectYamlFrontmatter', () => {
  it('detects a closed frontmatter block at the document start', () => {
    // '---\ntitle: doc\n---\n' is 19 chars; the body starts after it.
    const text = '---\ntitle: doc\n---\n\n# Body\n';
    expect(detectYamlFrontmatter(text)).toEqual({ start: 0, end: 19 });
  });

  it('accepts ... as the closing fence', () => {
    // '---\ntitle: doc\n...\n' is 19 chars.
    const text = '---\ntitle: doc\n...\nbody';
    expect(detectYamlFrontmatter(text)).toEqual({ start: 0, end: 19 });
  });

  it('returns null for a lone --- (thematic break, no closer)', () => {
    expect(detectYamlFrontmatter('---\njust text')).toBeNull();
  });

  it('returns null when the text does not start with ---', () => {
    expect(detectYamlFrontmatter('# heading\n---')).toBeNull();
    expect(detectYamlFrontmatter('prose')).toBeNull();
    expect(detectYamlFrontmatter('')).toBeNull();
  });

  it('detectYamlFrontmatter end lands at the body start (strip composes)', () => {
    const text = '---\na: 1\n---\n# Body';
    const range = detectYamlFrontmatter(text)!;
    expect(text.slice(range.end)).toBe('# Body');
  });
});

describe('stripYamlFrontmatter', () => {
  it('strips a frontmatter block including its trailing newline', () => {
    expect(stripYamlFrontmatter('---\ntitle: x\n---\n# Hi')).toBe('# Hi');
  });

  it('returns the text unchanged when no frontmatter is present', () => {
    expect(stripYamlFrontmatter('# Hi')).toBe('# Hi');
    expect(stripYamlFrontmatter('---\nunclosed')).toBe('---\nunclosed');
  });

  it('detectMarkdownPaste flags frontmatter and treats --- as a block signal', () => {
    const r = detectMarkdownPaste('---\ntitle: x\n---\n\n# Hi');
    expect(r.hasFrontmatter).toBe(true);
    expect(r.markdownLike).toBe(true);
  });

  it('frontmatter-only text is markdownLike (fence signal) but converts to no blocks', () => {
    const r = detectMarkdownPaste('---\ntitle: x\n---');
    expect(r.hasFrontmatter).toBe(true);
    expect(r.markdownLike).toBe(true);
  });
});

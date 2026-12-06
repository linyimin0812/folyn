/**
 * highlightStyle tests — guards the shared --cm-* token contract.
 *
 * folynHighlightStyle colors every CodeMirror surface through themed
 * var(--cm-*) tokens (JSON viewer, JSON diff, HTML source canvas, and the
 * markdown editor's code blocks), so its tag → token mapping is a
 * cross-cutting contract: one wrong entry repaints four editors. Pure
 * configuration assertions — no EditorView is mounted. HighlightStyle
 * keeps the spec objects it was defined with on `.specs`, and @lezer
 * modifier application is cached, so the tag instances compared here are
 * the identical objects the style was built from.
 *
 * The second half pins the palette itself: the values live in index.css
 * `[data-theme]` blocks, and a single typo'd hex silently ships the wrong
 * color to every editor, so the 15-token × 2-theme VS Code Dark+/Light+
 * table is asserted against the real CSS text.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { tags } from '@lezer/highlight';
import { folynHighlightStyle } from './highlightStyle';
import type { Tag } from '@lezer/highlight';
import type { TagStyle } from '@codemirror/language';

const t = tags;

/** A spec matches a tag when its `tag` field — single or list — holds it. */
const covers = (spec: TagStyle, tag: Tag): boolean =>
  Array.isArray(spec.tag)
    ? spec.tag.some((entry) => entry === tag)
    : spec.tag === tag;

/** The spec that styles the given tag, if the style defines one. */
const specFor = (tag: Tag): TagStyle | undefined =>
  folynHighlightStyle.specs.find((spec) => covers(spec, tag));

describe('folynHighlightStyle', () => {
  it('styles punctuation with the dedicated --cm-punct token', () => {
    const punct = specFor(t.punctuation);
    expect(punct).toBeDefined();
    expect(punct?.color).toBe('var(--cm-punct)');
  });

  it('keeps the JSON key mappings on their tokens', () => {
    // JSON object keys parse as definition(propertyName) nodes.
    expect(specFor(t.definition(t.propertyName))?.color).toBe('var(--cm-prop)');
    expect(specFor(t.string)?.color).toBe('var(--cm-string)');
    // Numbers resolve through the t.literal parent.
    expect(specFor(t.literal)?.color).toBe('var(--cm-number)');
  });

  it('keeps atom and bool on --cm-atom', () => {
    // true/false/null land in the atom color group.
    expect(specFor(t.atom)?.color).toBe('var(--cm-atom)');
    expect(specFor(t.bool)?.color).toBe('var(--cm-atom)');
  });

  it('leaves operators unstyled (foreground), matching VS Code', () => {
    expect(specFor(t.operator)).toBeUndefined();
  });
});

/** VS Code Dark+ — the dark-theme code-highlight palette. */
const DARK_PLUS: Record<string, string> = {
  '--cm-meta': '#d7ba7d',
  '--cm-keyword': '#569cd6',
  '--cm-atom': '#569cd6',
  '--cm-number': '#b5cea8',
  '--cm-string': '#ce9178',
  '--cm-regexp': '#d16969',
  '--cm-var-def': '#4fc1ff',
  '--cm-var-local': '#9cdcfe',
  '--cm-type': '#4ec9b0',
  '--cm-class': '#4ec9b0',
  '--cm-var-special': '#569cd6',
  '--cm-prop': '#9cdcfe',
  '--cm-comment': '#6a9955',
  '--cm-invalid': '#f14c4c',
  // Custom soft foreground (VS Code leaves punctuation at fg).
  '--cm-punct': '#8c8c8c',
};

/** VS Code Light+ — the light-theme code-highlight palette. */
const LIGHT_PLUS: Record<string, string> = {
  '--cm-meta': '#795e26',
  '--cm-keyword': '#0000ff',
  '--cm-atom': '#0000ff',
  '--cm-number': '#098658',
  '--cm-string': '#a31515',
  '--cm-regexp': '#811f3f',
  '--cm-var-def': '#001080',
  '--cm-var-local': '#001080',
  '--cm-type': '#267f99',
  '--cm-class': '#267f99',
  '--cm-var-special': '#0070c1',
  '--cm-prop': '#0451a5',
  '--cm-comment': '#008000',
  '--cm-invalid': '#e51400',
  // Custom soft foreground (VS Code leaves punctuation at fg).
  '--cm-punct': '#707070',
};

/** The `--cm-*` declarations of one `[data-theme]` block in index.css.
 *  The [data-theme] blocks are flat (no nested rules), so the first
 *  non-greedy `\n}` closes the block. Resolved via `fileURLToPath` — under
 *  jsdom the `URL` global is `window.URL`, which mangles file: bases. */
function cmTokens(theme: 'light' | 'dark'): Record<string, string> {
  const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../index.css');
  const css = readFileSync(cssPath, 'utf8');
  const block = css.match(new RegExp(`\\[data-theme="${theme}"\\][^{]*\\{([\\s\\S]*?)\\n\\}`));
  if (!block) throw new Error(`[data-theme="${theme}"] block not found in index.css`);
  const out: Record<string, string> = {};
  for (const decl of block[1].matchAll(/(--cm-[a-z-]+)\s*:\s*([^;]+);/g)) {
    out[decl[1]] = decl[2].trim();
  }
  return out;
}

describe('index.css --cm-* palette', () => {
  it('dark tokens match the VS Code Dark+ palette', () => {
    expect(cmTokens('dark')).toMatchObject(DARK_PLUS);
  });

  it('light tokens match the VS Code Light+ palette', () => {
    expect(cmTokens('light')).toMatchObject(LIGHT_PLUS);
  });

  it('keeps the indent-guide tokens out of the palette swap', () => {
    expect(cmTokens('dark')).toMatchObject({
      '--cm-indent': '#333e63',
      '--cm-indent-active': '#4d5c94',
    });
    expect(cmTokens('light')).toMatchObject({
      '--cm-indent': '#c8d0e8',
      '--cm-indent-active': '#a9b6dc',
    });
  });
});

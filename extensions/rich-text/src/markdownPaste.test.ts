import { describe, it, expect, vi } from 'vitest';
import { getSchema, getExtensionField } from '@tiptap/react';
import type { Editor, JSONContent } from '@tiptap/react';
import type { EditorView } from '@tiptap/pm/view';
import type { Plugin } from '@tiptap/pm/state';
import {
  decideMarkdownPaste,
  insertMarkdownBlocks,
  insertRawMarkdownText,
  buildMarkdownPastePreview,
  MarkdownPaste,
  type MarkdownPasteAction,
  type MarkdownPasteHandler,
  type MarkdownPasteHostPayload,
} from './markdownPaste';
import { getRichTextExtensions } from './richTextExtensions';
import { detectMarkdownPaste } from './markdownPasteDetect';

// ── decideMarkdownPaste (pure policy) ─────────────────────────────────────

describe('decideMarkdownPaste', () => {
  const base = { hasHtml: false, shiftKey: false, inCodeContext: false, markdownLike: true, mode: 'ask' };

  it('shift-paste (the paste-as-text gesture) always falls through', () => {
    for (const mode of ['ask', 'convert', 'text'] as const) {
      expect(decideMarkdownPaste({ ...base, mode, shiftKey: true })).toBe('fall-through');
    }
  });

  it('a code-block selection falls through (pasted markdown is source there)', () => {
    for (const mode of ['ask', 'convert', 'text'] as const) {
      expect(decideMarkdownPaste({ ...base, mode, inCodeContext: true })).toBe('fall-through');
    }
  });

  it('a text/html clipboard falls through (rich source → default HTML paste)', () => {
    for (const mode of ['ask', 'convert', 'text'] as const) {
      expect(decideMarkdownPaste({ ...base, mode, hasHtml: true })).toBe('fall-through');
    }
  });

  it('non-markdown-like text falls through regardless of mode', () => {
    for (const mode of ['ask', 'convert', 'text'] as const) {
      expect(decideMarkdownPaste({ ...base, mode, markdownLike: false })).toBe('fall-through');
    }
  });

  it("mode 'text' (remembered keep-raw) falls through to the default paste", () => {
    expect(decideMarkdownPaste({ ...base, mode: 'text' })).toBe('fall-through');
  });

  it("mode 'convert' (remembered) claims and converts", () => {
    expect(decideMarkdownPaste({ ...base, mode: 'convert' })).toBe('convert');
  });

  it("default mode 'ask' claims and asks", () => {
    expect(decideMarkdownPaste({ ...base, mode: 'ask' })).toBe('ask');
  });

  it('priority: shift beats code context beats html beats markdown-like beats mode', () => {
    // All fall-through reasons co-present → still fall-through.
    expect(
      decideMarkdownPaste({
        hasHtml: true, shiftKey: true, inCodeContext: true,
        markdownLike: true, mode: 'convert',
      }),
    ).toBe('fall-through');
    // html present even with markdown-like text → fall-through.
    expect(
      decideMarkdownPaste({
        hasHtml: true, shiftKey: false, inCodeContext: false,
        markdownLike: true, mode: 'convert',
      }),
    ).toBe('fall-through');
    // Only the mode can flip a structurally-eligible paste to non-claiming.
    expect(
      decideMarkdownPaste({
        hasHtml: false, shiftKey: false, inCodeContext: false,
        markdownLike: true, mode: 'text',
      }),
    ).toBe('fall-through');
  });
});

// ── insertMarkdownBlocks guard ────────────────────────────────────────────

describe('insertMarkdownBlocks', () => {
  it('refuses to insert an empty block list without touching the editor', () => {
    const editor = {
      chain: () => {
        throw new Error('chain() must not run for an empty block list');
      },
    } as unknown as Parameters<typeof insertMarkdownBlocks>[0];
    expect(insertMarkdownBlocks(editor, [])).toBe(false);
    expect(insertMarkdownBlocks(editor, undefined as unknown as [])).toBe(false);
  });
});

// ── insertRawMarkdownText: the keep-raw arm must land text VERBATIM ────────
// insertContent(<string>) routes the string through tiptap's DOMParser, so
// markdown source carrying inline HTML (`<br>`, `<b>x</b>`) would be parsed
// as HTML and mangled into hardBreak/bold nodes. The keep-raw promise (PRD:
// “保留原文 → 原样插入纯文本”) requires the text-node JSONContent form, which
// tiptap inserts via tr.insertText — verbatim, no HTML parsing.

describe('insertRawMarkdownText', () => {
  const insertCalls: JSONContent[] = [];
  const chain = {
    focus: () => chain,
    insertContent: (value: JSONContent) => {
      insertCalls.push(value);
      return chain;
    },
    run: () => true,
  };
  const editor = { chain: () => chain } as unknown as Editor;

  it('passes a text-node JSONContent (NOT the raw string) to insertContent', () => {
    insertCalls.length = 0;
    const raw = '# T\n\n<b>x</b> and <br>';
    expect(insertRawMarkdownText(editor, raw)).toBe(true);
    expect(insertCalls).toEqual([{ type: 'text', text: raw }]);
  });

  it('refuses to insert empty text without touching the editor', () => {
    insertCalls.length = 0;
    expect(insertRawMarkdownText(editor, '')).toBe(false);
    expect(insertCalls).toEqual([]);
  });
});

// ── preview builder ───────────────────────────────────────────────────────

describe('buildMarkdownPastePreview', () => {
  it('shows the first three non-blank lines', () => {
    expect(buildMarkdownPastePreview('# T\n\npara\n\nthird\nfourth')).toBe('# T\npara\nthird\n…');
  });

  it('truncates long lines with an inline ellipsis', () => {
    const long = 'a'.repeat(100);
    expect(buildMarkdownPastePreview(long)).toBe(`${'a'.repeat(80)}…`);
  });

  it('returns everything for short input', () => {
    expect(buildMarkdownPastePreview('# T')).toBe('# T');
  });
});

// ── plugin priority in the extension stack ────────────────────────────────

describe('extension registration order', () => {
  it('RichTextImage → MarkdownTablePaste → MarkdownPaste (image wins, then tables, then source)', () => {
    // Same-priority plugins run in registration order; a table clipboard is
    // consumed by the table flow (direct conversion, no prompt) and never
    // reaches the generic markdown plugin; an image-file paste is claimed by
    // RichTextImage before either text flow.
    const names = getRichTextExtensions().map((ext) => ext.name);
    const imageIdx = names.indexOf('image'); // RichTextImage extends @tiptap/extension-image → name 'image'
    const tableIdx = names.indexOf('markdownTablePaste');
    const markdownIdx = names.indexOf('markdownPaste');
    expect(imageIdx).toBeGreaterThanOrEqual(0);
    expect(tableIdx).toBeGreaterThanOrEqual(0);
    expect(markdownIdx).toBeGreaterThanOrEqual(0);
    expect(imageIdx).toBeLessThan(tableIdx);
    expect(tableIdx).toBeLessThan(markdownIdx);
  });

  it('the markdownPaste extension contributes no schema nodes/marks of its own', () => {
    // MarkdownPaste is a plain Extension (adds only a paste plugin), so the
    // schema is unchanged — verified by type and by identical node/mark key
    // sets with and without it (export pipeline unaffected).
    expect(MarkdownPaste.type).toBe('extension');
    const withPaste = getSchema(getRichTextExtensions())!;
    const withoutPaste = getSchema(
      getRichTextExtensions().filter((ext) => ext.name !== 'markdownPaste'),
    )!;
    expect(Object.keys(withPaste.nodes)).toEqual(Object.keys(withoutPaste.nodes));
    expect(Object.keys(withPaste.marks)).toEqual(Object.keys(withoutPaste.marks));
  });
});

// ── detection × decision integration (pure, no editor) ────────────────────

describe('detect + decide integration', () => {
  it('a plain markdown-table clipboard is not claimed by the generic flow', () => {
    const table = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    const action: MarkdownPasteAction = decideMarkdownPaste({
      hasHtml: false,
      shiftKey: false,
      inCodeContext: false,
      markdownLike: detectMarkdownPaste(table).markdownLike,
      mode: 'ask',
    });
    expect(action).toBe('fall-through');
  });

  it('a markdown document paste with mode ask claims and asks', () => {
    const doc = '# Title\n\n- one\n- two\n';
    expect(
      decideMarkdownPaste({
        hasHtml: false,
        shiftKey: false,
        inCodeContext: false,
        markdownLike: detectMarkdownPaste(doc).markdownLike,
        mode: 'ask',
      }),
    ).toBe('ask');
  });
});

// ── plugin wiring (handlePaste with structural stubs — no live view) ───────
// ponytail: jsdom can't host a prosemirror EditorView (file-type-editors.md
// “jsdom ceiling”), but handlePaste itself only needs the fields it reads:
// clipboardData.getData / preventDefault (event), input.shiftKey /
// state.selection…parent.type.spec.code (view), and editor.chain() for the
// convert dispatch. Structural stubs pin the ACTUAL wiring — gate ordering
// (bypassed pastes never reach the host hook, so no dialog side effect),
// preventDefault/claim semantics, the single dispatch site, and the shift
// bypass reading the same view.input.shiftKey flag prosemirror-view does.

describe('markdownPastePlugin handlePaste wiring', () => {
  const MARKDOWN_DOC = '# Title\n\n- one\n- two\n';
  const PLAIN_TEXT = 'Just an ordinary sentence with no markdown signals.';

  /**
   * Resolve the extension's plugin via tiptap's public getExtensionField and
   * return its handlePaste together with the insertContent payloads recorded
   * through the fake editor the plugin captured at creation time.
   */
  function makeHandlePaste(
    onMarkdownPaste?: MarkdownPasteHandler,
    { runResult = true }: { runResult?: boolean } = {},
  ) {
    const insertCalls: (JSONContent | JSONContent[])[] = [];
    const chain = {
      focus: () => chain,
      insertContent: (value: JSONContent | JSONContent[]) => {
        insertCalls.push(value);
        return chain;
      },
      run: () => runResult,
    };
    const editor = { chain: () => chain } as unknown as Editor;
    const addProseMirrorPlugins = getExtensionField(
      MarkdownPaste,
      'addProseMirrorPlugins',
      { name: MarkdownPaste.name, options: { onMarkdownPaste }, editor, storage: {} },
    ) as () => Plugin[];
    const plugin = addProseMirrorPlugins()[0]!;
    const handlePaste = plugin.props.handlePaste as unknown as (
      view: EditorView,
      event: ClipboardEvent,
    ) => boolean | undefined;
    expect(typeof handlePaste).toBe('function');
    return { handlePaste, insertCalls };
  }

  /** Structural ClipboardEvent stub (jsdom has no DataTransfer). */
  function makeEvent(plain: string, html = ''): ClipboardEvent {
    return {
      clipboardData: {
        getData: (type: string) => (type === 'text/html' ? html : plain),
      },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
  }

  /** Structural EditorView stub: input.shiftKey + code-context selection. */
  function makeView({ shift = false, code = false } = {}): EditorView {
    return {
      input: { shiftKey: shift },
      state: {
        selection: {
          $from: { parent: { type: { spec: code ? { code: true } : {} } } },
        },
      },
    } as unknown as EditorView;
  }

  /** Host hook that records every payload it receives. */
  function recordingHook(mode: 'ask' | 'convert' | 'text') {
    const calls: MarkdownPasteHostPayload[] = [];
    const handler: MarkdownPasteHandler = (payload) => {
      calls.push(payload);
      return mode;
    };
    return { handler, calls };
  }

  it("'ask' claims the paste (preventDefault + true) WITHOUT dispatching", () => {
    // Single dispatch site: on 'ask' the extension holds the paste and the
    // host replays blocks/raw text on dialog resolve — a dispatch here would
    // double-insert.
    const { handler, calls } = recordingHook('ask');
    const { handlePaste, insertCalls } = makeHandlePaste(handler);
    const event = makeEvent(MARKDOWN_DOC);
    const result = handlePaste(makeView(), event);
    expect(calls).toHaveLength(1);
    expect(calls[0].rawText).toBe(MARKDOWN_DOC);
    expect(calls[0].content.length).toBeGreaterThan(0);
    expect(calls[0].content[0].type).toBe('heading');
    expect(calls[0].preview).toContain('# Title');
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(result).toBe(true);
    expect(insertCalls).toEqual([]);
  });

  it("'convert' dispatches exactly once with the converted blocks (extension-owned)", () => {
    const { handler, calls } = recordingHook('convert');
    const { handlePaste, insertCalls } = makeHandlePaste(handler);
    const event = makeEvent(MARKDOWN_DOC);
    const result = handlePaste(makeView(), event);
    expect(result).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(insertCalls).toHaveLength(1);
    const blocks = insertCalls[0] as JSONContent[];
    expect(Array.isArray(blocks)).toBe(true);
    expect(blocks[0].type).toBe('heading');
  });

  it("'convert' falls back to literal raw text when insertContent fails", () => {
    const { handler } = recordingHook('convert');
    const { handlePaste, insertCalls } = makeHandlePaste(handler, { runResult: false });
    const result = handlePaste(makeView(), makeEvent(MARKDOWN_DOC));
    expect(result).toBe(true);
    expect(insertCalls).toHaveLength(2);
    // Second call is the raw-text fallback as a literal text node (NOT the
    // raw string — insertContent(<string>) would parse it as HTML).
    expect(insertCalls[1]).toEqual({ type: 'text', text: MARKDOWN_DOC });
  });

  it('ask payload: frontmatter kept in rawText, stripped from content', () => {
    // Keep-on-raw keeps the original clipboard text verbatim; convert skips
    // the frontmatter (remark would misparse it — see markdownToTiptap.ts).
    const { handler, calls } = recordingHook('ask');
    const { handlePaste } = makeHandlePaste(handler);
    handlePaste(makeView(), makeEvent('---\ntitle: x\n---\n# Hi'));
    expect(calls[0].rawText).toBe('---\ntitle: x\n---\n# Hi');
    expect(calls[0].content[0].type).toBe('heading');
  });

  it("'text' (remembered keep-raw) falls through: not claimed, no dispatch", () => {
    const { handler, calls } = recordingHook('text');
    const { handlePaste, insertCalls } = makeHandlePaste(handler);
    const event = makeEvent(MARKDOWN_DOC);
    const result = handlePaste(makeView(), event);
    // The hook IS consulted (it owns the mode) but the paste is not claimed.
    expect(calls).toHaveLength(1);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(result).toBe(false);
    expect(insertCalls).toEqual([]);
  });

  it('shift-paste bypasses BEFORE the host hook (no dialog side effect)', () => {
    const { handler, calls } = recordingHook('ask');
    const { handlePaste } = makeHandlePaste(handler);
    const event = makeEvent(MARKDOWN_DOC);
    const result = handlePaste(makeView({ shift: true }), event);
    expect(calls).toHaveLength(0);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(result).toBe(false);
  });

  it('a text/html clipboard bypasses before the host hook', () => {
    const { handler, calls } = recordingHook('ask');
    const { handlePaste } = makeHandlePaste(handler);
    const result = handlePaste(makeView(), makeEvent(MARKDOWN_DOC, '<p>rich</p>'));
    expect(calls).toHaveLength(0);
    expect(result).toBe(false);
  });

  it('a code-block selection bypasses before the host hook', () => {
    const { handler, calls } = recordingHook('ask');
    const { handlePaste } = makeHandlePaste(handler);
    const result = handlePaste(makeView({ code: true }), makeEvent(MARKDOWN_DOC));
    expect(calls).toHaveLength(0);
    expect(result).toBe(false);
  });

  it('non-markdown plain text bypasses before the host hook', () => {
    const { handler, calls } = recordingHook('ask');
    const { handlePaste } = makeHandlePaste(handler);
    const result = handlePaste(makeView(), makeEvent(PLAIN_TEXT));
    expect(calls).toHaveLength(0);
    expect(result).toBe(false);
  });

  it('no host hook (export pipeline shape) → inert fall-through', () => {
    const { handlePaste, insertCalls } = makeHandlePaste(undefined);
    const event = makeEvent(MARKDOWN_DOC);
    const result = handlePaste(makeView(), event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(result).toBe(false);
    expect(insertCalls).toEqual([]);
  });

  it('an empty clipboard falls through', () => {
    const { handler, calls } = recordingHook('ask');
    const { handlePaste } = makeHandlePaste(handler);
    const result = handlePaste(makeView(), makeEvent(''));
    expect(calls).toHaveLength(0);
    expect(result).toBe(false);
  });
});

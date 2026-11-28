import { Extension } from '@tiptap/react';
import type { Editor, JSONContent } from '@tiptap/react';
import type { EditorView } from '@tiptap/pm/view';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { detectMarkdownPaste } from './markdownPasteDetect';
import { markdownToTiptapBlocks } from './markdownToTiptap';

// ponytail: smart paste → Markdown source paste flow (the generic counterpart
// of markdownTablePaste). When the clipboard holds PLAIN TEXT ONLY (no
// text/html) whose content looks like Markdown source, this routes the paste
// through the onMarkdownPaste host hook — the same three-state
// ('ask' | 'convert' | 'text') protocol the table flow uses, with a
// MarkdownConvertDialog on the 'ask' arm. Runs AFTER MarkdownTablePaste
// (registration order in getRichTextExtensions), so a pure markdown TABLE
// clipboard is consumed by the table flow first (direct conversion, no
// prompt) and never reaches this plugin. Shift-paste (the paste-as-plain-text
// gesture), code-block selections (source context) and rich (text/html)
// clipboards all fall through to ProseMirror's default paste handling.

const markdownPasteKey = new PluginKey('rich-text-markdown-paste');

/**
 * Minimal clipboard surface this plugin reads. Structural so the real
 * `DataTransfer` (browser) and a tiny test stub both satisfy it — same
 * pattern as markdownTablePaste (jsdom doesn't implement DataTransfer).
 */
export interface ClipboardReadSurface {
  getData(type: string): string;
}

/** Persisted host preference for markdown-source pastes. */
export type MarkdownPasteMode = 'ask' | 'convert' | 'text';

/** What the plugin does with a detected markdown-source paste. */
export type MarkdownPasteAction = 'fall-through' | 'convert' | 'ask';

/**
 * Pure paste-decision policy (unit-tested without a live editor):
 *   'fall-through' — do not claim the paste; ProseMirror's default plain-text
 *                    paste runs (shift-paste, code-block context, text/html
 *                    clipboards, non-markdown text and the remembered 'text'
 *                    mode all resolve here).
 *   'convert'      — claim (preventDefault) and insert the converted blocks.
 *   'ask'          — claim and hold for the host's confirmation dialog.
 *
 * Priority order:
 *   1. shiftKey — the paste-as-plain-text gesture (⌘/Ctrl+Shift+V) always
 *      bypasses; prosemirror-view itself pastes plain text in that case.
 *   2. inCodeContext — the selection sits inside a code block: pasted
 *      markdown there is source text, not rich content to convert.
 *   3. hasHtml — the source is rich; ProseMirror's default HTML paste
 *      already handles it (status quo for editor/web copies).
 *   4. Not markdown-like — ordinary plain text.
 *   5. Mode 'text' — remembered "keep raw".
 *   6. Mode 'convert' / 'ask' — claim the paste accordingly.
 */
export function decideMarkdownPaste(input: {
  hasHtml: boolean;
  shiftKey: boolean;
  inCodeContext: boolean;
  markdownLike: boolean;
  mode: MarkdownPasteMode;
}): MarkdownPasteAction {
  if (input.shiftKey) return 'fall-through';
  if (input.inCodeContext) return 'fall-through';
  if (input.hasHtml) return 'fall-through';
  if (!input.markdownLike) return 'fall-through';
  if (input.mode === 'text') return 'fall-through';
  return input.mode === 'convert' ? 'convert' : 'ask';
}

/** Payload handed to the host via onMarkdownPaste. */
export interface MarkdownPasteHostPayload {
  view: EditorView;
  /** The raw clipboard text (for the keep-raw path). */
  rawText: string;
  /** Converted rich-text blocks (for the convert path). */
  content: JSONContent[];
  /** Short clipboard preview for the confirmation dialog (mono block). */
  preview: string;
}

/**
 * Host hook — same protocol shape as onTablePaste. Called synchronously from
 * handlePaste once a markdown-like plain-text paste is detected:
 *   'convert' — the plugin inserts the converted blocks (the host returns
 *               this when its persisted mode is 'convert'; it does NOT
 *               dispatch itself — single dispatch site).
 *   'text'    — keep raw: the plugin returns false so the default paste runs.
 *   'ask'     — the host shows MarkdownConvertDialog and dispatches (converted
 *               blocks or raw text) on resolve.
 */
export type MarkdownPasteHandler = (payload: MarkdownPasteHostPayload) => MarkdownPasteMode;

/**
 * Insert converted markdown blocks at the current selection. Returns false
 * when there is nothing to insert (e.g. frontmatter-only source) or the
 * editor rejects the content. Uses insertContent (not a raw PM
 * replaceSelectionWith) so tiptap handles splitting/merging paragraphs at
 * the cursor and schema-fits each block.
 */
export function insertMarkdownBlocks(editor: Editor, blocks: JSONContent[]): boolean {
  if (!blocks || blocks.length === 0) return false;
  return editor.chain().focus().insertContent(blocks).run();
}

/**
 * Insert the raw clipboard markdown as PLAIN TEXT (the keep-raw arm, and the
 * fallback when converted blocks are rejected). insertContent(<string>)
 * parses the string as HTML (tiptap routes it through DOMParser), so markdown
 * source carrying inline HTML tags (`<br>`, `<b>x</b>`, `<img …>`) would be
 * mangled into hardBreak/bold/Image nodes instead of landing literally. A
 * JSON text node takes tiptap's isOnlyTextContent fast path (`tr.insertText`),
 * which inserts the string verbatim — the "keep the raw markdown" promise.
 */
export function insertRawMarkdownText(editor: Editor, rawText: string): boolean {
  if (!rawText) return false;
  return editor.chain().focus().insertContent({ type: 'text', text: rawText }).run();
}

/**
 * Whether Shift was held at paste time. ClipboardEvent carries no modifier
 * properties in the DOM spec, so this reads the same flag prosemirror-view's
 * own paste handler uses to switch to plain-text parsing: the internal
 * input state, tracked from keydown (editHandlers.paste → view.input.shiftKey).
 * It is not part of the public EditorView type, hence the structural cast.
 */
function isShiftPaste(view: EditorView): boolean {
  const input = (view as unknown as { input?: { shiftKey?: boolean } }).input;
  return input?.shiftKey === true;
}

/**
 * Whether the selection sits inside a code block — pasted markdown there is
 * source text (markdown tutorials, fenced examples) and must stay raw. Same
 * check prosemirror-view uses to force plain-text pastes in code context.
 */
function isCodeContext(view: EditorView): boolean {
  return view.state.selection.$from.parent.type.spec.code === true;
}

/**
 * Build a compact clipboard preview for the dialog: the first three
 * non-blank lines, each hard-truncated with an inline ellipsis, plus a
 * trailing ellipsis line when more lines follow. Pure — exported for tests.
 */
export function buildMarkdownPastePreview(rawText: string): string {
  const nonBlank = rawText
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  const shown = nonBlank
    .slice(0, 3)
    .map((line) => (line.length > 80 ? `${line.slice(0, 80)}…` : line));
  if (nonBlank.length > 3) shown.push('…');
  return shown.join('\n');
}

function markdownPastePlugin(editor: Editor, onMarkdownPaste?: MarkdownPasteHandler): Plugin {
  return new Plugin({
    key: markdownPasteKey,
    props: {
      handlePaste: (view: EditorView, event: ClipboardEvent) => {
        const cb = event.clipboardData;
        if (!cb) return false;
        const html = cb.getData('text/html');
        const rawText = cb.getData('text/plain');
        if (!rawText) return false;
        const shiftKey = isShiftPaste(view);
        const inCodeContext = isCodeContext(view);
        const detected = detectMarkdownPaste(rawText);
        // Structural gate (shift / code context / text/html / markdown-like)
        // runs BEFORE the host hook — the 'ask' arm has the side effect of
        // opening the host dialog, so it must not fire for bypassed pastes.
        // The probe mirrors decideMarkdownPaste's structural arms with a
        // neutral mode ('ask' never falls through on the mode branch alone).
        const gate = decideMarkdownPaste({
          hasHtml: Boolean(html),
          shiftKey,
          inCodeContext,
          markdownLike: detected.markdownLike,
          mode: 'ask',
        });
        if (gate === 'fall-through') return false;
        // Convert now (pure + cheap) so the payload carries both the raw text
        // and the blocks; the host holds it while the dialog is open.
        const content = markdownToTiptapBlocks(rawText);
        const preview = buildMarkdownPastePreview(rawText);
        // No host hook (export pipeline calls getRichTextExtensions without
        // one) → ponytail: default plain-text paste. Unlike the table flow
        // (which converts directly without a host), markdown conversion
        // without an explicit opt-in would silently rewrite pasted text —
        // the conservative fall-through keeps the plugin inert there.
        const mode: MarkdownPasteMode = onMarkdownPaste
          ? onMarkdownPaste({ view, rawText, content, preview })
          : 'text';
        const action = decideMarkdownPaste({
          hasHtml: Boolean(html),
          shiftKey,
          inCodeContext,
          markdownLike: detected.markdownLike,
          mode,
        });
        if (action === 'fall-through') return false;
        event.preventDefault();
        if (action === 'convert') {
          // ponytail: single dispatch site — the host does NOT dispatch on
          // 'convert' (the table flow follows the same contract since its
          // double-insert fix). If the schema rejects the converted JSON,
          // fall back to the raw text so the paste never silently loses
          // content.
          if (!insertMarkdownBlocks(editor, content)) {
            insertRawMarkdownText(editor, rawText);
          }
        }
        // 'ask' → the extension claims the paste (preventDefault) and the
        // host replays blocks or raw text on dialog resolve.
        return true;
      },
    },
  });
}

/**
 * TipTap extension: detects Markdown SOURCE text on plain-text paste (no
 * text/html on the clipboard) and routes it through the onMarkdownPaste
 * host hook — 'ask' (dialog), 'convert' (insert now) or 'text' (default
 * paste). Registered in getRichTextExtensions AFTER MarkdownTablePaste so
 * pure markdown-table clipboards are handled by the table flow first.
 */
export const MarkdownPaste = Extension.create<{ onMarkdownPaste?: MarkdownPasteHandler }>({
  name: 'markdownPaste',
  addOptions() {
    return { onMarkdownPaste: undefined };
  },
  addProseMirrorPlugins() {
    return [markdownPastePlugin(this.editor, this.options.onMarkdownPaste)];
  },
});

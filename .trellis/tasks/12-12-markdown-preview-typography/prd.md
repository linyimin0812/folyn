# Markdown reading for technical proposals and podcast articles

The reader needs scannable technical decisions, tables and code as well as a continuous long-form column with distinct quotations. Move away from repeated blue bars, ruled headings and boxed labels. Use existing local fonts and reading variables. Keep light/dark, split mode, and shared live typography aligned. Preserve code controls, source gaps, zoom, selection, syntax colors, and existing editor tab-size preferences. No change to rendering, settings or source syntax.

## Acceptance

- Check mixed Chinese/English headings, prose, links, quotes, lists, tables and code at full and split widths, with light and dark themes.
- No prose entrance. Test interrupted focus entry, immediate keyboard access and reduced motion. No full build.

## Motion inventory before editing markdown-preview.css

| Element and line | Role | Start | Duration | Motion | Relationship |
| --- | --- | --- | --- | --- | --- |
| Article and code controls 169–191, 401 | Static | — | — | None | Available immediately |
| Table focus action 545–561 | Support | hover or focus | 120ms | opacity | Together with row hover, no exit delay |
| Focus overlay 483–494 | Lead | open | 140ms | opacity | Carries dialog, actions and content |
| Dialog 496–509 | Static | — | — | Remove rise, zoom and second fade | Carried by overlay |
| Link underline 207–215 | Support | hover | 120ms | existing color | Independent of delayed preview |
| Link popover 1345–1363 | Lead | mount | 140ms | opacity | Carries excerpt |

## Verification

WebKit fixtures rendered both themes, a 720px reading column, and split panes at 380px and 408px. The focus action cleared the right-aligned header by 6px at 380px. Focus re-entry frame samples showed a single surface with a fixed position. Verified reduced motion, keyboard focus and rapid hover reversals. Five focused test suites passed (68 tests). No full build or native app run. No change to rendering contracts. User will commit manually.

## Follow-up — mixed scripts

Use the reference screenshot to check that Chinese paragraphs with Latin identifiers and version numbers share a margin with numbered lists. Preserve native spacing in English and Korean, links, code, explicit alignment and the original document text. Check Japanese, narrow columns and line wraps. Keep prose static.

## Follow-up — quotations

Restore natural line wrapping for quotation paragraphs at every reading width. Keep heading balance, intentional line breaks and preformatted run output.
Apply the same script-aware justification to prose quotations as body paragraphs. Keep natural wrapping and preserve run output.

## Follow-up — full-width diagrams

Default rendered diagram fences and Mermaid directives to the reading column width. Preserve aspect ratio, explicit width overrides, ordinary image sizing and double-click reset. Match live Mermaid and exported Markdown. No new motion.

## Follow-up — squeezed table columns

Keep body text legible in every column of mixed long/short CJK tables. Keep automatic sizing and explicit alignment. Confine wide content to horizontal scrolling within the table. Reserve space for the focus action in the header only.

## Follow-up — horizontal rules

Render Markdown horizontal rules at full column width. Keep escaped dashes as plain text and preserve code, Setext headings and YAML.

## Follow-up — Markdown mode icons

Redraw the Markdown top bar's source, live editing and reading icons to distinguish the capabilities at toolbar size. Keep button order, labels, actions, pressed states and other file types unchanged. Check the production vectors at desktop size against both themes.

| Element | Role | Start | Duration | Motion | Relationship |
| --- | --- | --- | --- | --- | --- |
| Markdown mode button background and foreground, Topbar.tsx 219 | Feedback | selection | existing 150ms | color only | Together, no delay |
| Three glyphs, Topbar.tsx 225 | Static | — | — | None | Fixed while switching by mouse or keyboard |

## Follow-up — Markdown edit glyph

Use the shared edit (pencil) glyph for the Markdown top bar's source (`edit`) control instead of the source-code glyph, so the edit affordance matches other file types. Keep the live editing and reading glyphs, button order, labels, actions and pressed states unchanged. Verified the three 16px vectors on the toolbar; the Topbar suite passes. No full build.

## Follow-up — live Markdown caret
Use CodeMirror's measured cursor rectangle for the font and zoom at each insertion point in live Markdown. Preserve source editing and cursor color. Check wrapped CJK paragraphs with inline code, headings, blank lines and zoom.

## Follow-up — stable code editing
Keep the visible code block and first code line in place when opening its source in live Markdown. Check fences with and without a language, switching between blocks, an active blank line above the block and zoom. Preserve focus, source text and selection behavior.

## Follow-up — lists of inline file extensions
Prevent excessive justification gaps before consecutive dot-prefixed code tokens. Keep short suffixes together, respect explicit breaks, and preserve text, normal prose alignment and long identifier wrapping.

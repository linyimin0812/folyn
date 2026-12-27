# Markdown Rendering Pipeline

> Unified pipeline that turns Markdown source into React nodes or HTML string. Covers math (MathJax), code, directives, and the contract between editor-side highlighting and renderer-side parsing.

---

## Scope

Applies to every site that renders Markdown in the desktop app:

- `components/file-types/markdown/MarkdownPreview.tsx` — primary preview pane
- `components/chat/MessageContent.tsx` — chat message bodies
- `services/exportService.ts` — HTML/PDF export
- `components/file-types/mmap/topicMarkdown.ts` — mind-map node text

All four call sites MUST go through the dual API in `services/markdown/renderMarkdown.ts`. No site hand-rolls its own `unified()` chain.

EXCEPTION (as old as the pipeline itself): `MarkdownPreview.tsx` runs a RICHER chain — it needs the preview-only concerns (`rehypeBlankGap` cursor-sync gaps, `rehypeHighlight` code coloring, the directive/raw-HTML component map, `rehypeSourceLine` stamps, frontmatter). That chain now lives in `components/file-types/markdown/markdownPipeline.ts` (`buildMarkdownPipeline(opts)` / `renderMarkdownBody(md, opts)`) and is the single source for BOTH the full-document render and the per-chunk windowed render (see the chunked/full parity contract). Do not add a third chain; do not inline the chain back into the component.

---

## Signatures

```typescript
// services/markdown/renderMarkdown.ts

interface MathRenderOptions {
  // future opts (image resolver, etc.) — currently empty
}

function renderMarkdownToReact(md: string, opts?: MathRenderOptions): ReactNode;
function renderMarkdownToHtml(md: string, opts?: MathRenderOptions): string;
function transformMathBrackets(md: string): string;     // \[..\] / \(..\) → $$..$$ / $..$
function unwrapInlineMath(md: string): string;          // collapse \n adjacent to inline math → space
function findMathSegments(md: string): MathSegment[];    // shared code-segment scanner
const MATHJAX_CONTAINER_CSS: string;                    // pinned font for SVG ex-unit
```

```typescript
// components/file-types/markdown/markdownPipeline.ts — MarkdownPreview's richer chain

interface MarkdownPipelineOptions {
  componentMap: Record<string, React.ComponentType<any>>;
  sourceLineOffset: number;                             // frontmatter line count → doc-absolute data-source-line
  blankGap?: { offset: number; totalLines?: number };    // per-chunk gap config; omitted → no gaps
}

function buildMarkdownPipeline(opts: MarkdownPipelineOptions): Processor; // the shared chain
function renderMarkdownBody(md: string, opts: MarkdownPipelineOptions): React.ReactElement;
```

```typescript
// components/file-types/markdown/chunkMarkdown.ts

interface MarkdownChunk { startLine: number; lineCount: number; blankLinesAfter: number }
interface ChunkedMarkdown { chunks: MarkdownChunk[]; hasReferenceDefinitions: boolean }

function chunkMarkdown(body: string): ChunkedMarkdown;  // O(lines); boundaries only on real blank runs

`renderMarkdownToHtml` is `renderToStaticMarkup(renderMarkdownToReact(md, opts))` — they share one pipeline, not two.

---

## Pipeline

```
md source
  → transformMathBrackets (string preprocessor)
  → unwrapInlineMath (collapse single \n adjacent to inline math → space)
  → unified()
      .use(remarkParse)
      .use(remarkMath)              // $..$ / $$..$$ → math nodes
      .use(remarkGfm, remarkBreaks, remarkDirective, remarkDirectiveRehype)
      .use(remarkRehype)
      .use(rehypeMathjax)            // math nodes → inline SVG (SYNC, self-contained)
      .use(rehypeStringify | rehypeReact)
  → ReactNode | HTML string
```

### Image resize writeback (read by reading AND live views)

Image resize via the drag handle writes width back to the source line as an HTML comment placed immediately after the image: `![alt](url)<!-- width=N -->`. The comment is valid CommonMark raw HTML, so other markdown compilers (GitHub, VSCode preview, …) ignore the comment and still render the image at natural size. No legacy `=WxH` URL-suffix form is supported — that syntax was not portable CommonMark.

Diagram fences fill the available reading column by default. Live Mermaid uses the same rule. An explicit `width=N` sizes the wrapper up to the available width, and the diagram scales proportionally inside it. Resetting the resize handle restores the full width.

Marker contract (`mediaResize.ts`; reading view = `ResizableMedia`, live view = `MarkdownLiveBlocksExtension` image branch):

- **Writes are always integers.** `getResizedMediaWidth` rounds AFTER clamping — the clamp bound comes from `getBoundingClientRect().width` and is fractional (e.g. `737.796875`); rounding before the clamp let the fractional bound leak into the marker. `applyImageSize` also rounds the width it writes.
- **Reads tolerate polluted lines.** The pre-fix fractional markers survived the then integer-only strip regex, so every resize appended another marker (`<!-- width=720 --><!-- width=720.859375 --><!-- width=737.796875 -->`). `readSourceWidth('img')` matches ALL fractional-tolerant markers on the line and returns the LAST (most recent write); `applyImageSize` strips ALL markers (fractional included) before writing one rounded marker.
- **Live view hides the whole trailing comment run.** The image decoration covers the image syntax plus any run of width comments after it — regex `^(?:\s*<!--\s*width=\d+(?:\.\d+)?\s*-->)+` (leading `\s*` joins markers inside the run; the run stops at the first other character, so a following space, second image, or note stays visible). The persisted width applies whenever a run exists — the marker text itself never renders, matching reading mode where remark drops the comment as raw HTML.
- **Ceiling**: fence/mermaid width markers (` ```mermaid width=300 `) stay integer-only; a pre-fix polluted fractional fence marker leaves `.NNNN` residue on the next fence resize.

`processSync` is used. MathJax SVG output is generated at parse time, not via async `typesetPromise`.

---

## Contracts

### Math syntax recognized

| Syntax | Meaning | Handled by |
|--------|---------|-----------|
| `$...$` | inline math | remark-math |
| `$$...$$` | display math | remark-math |
| `\[...\]` | display math (LaTeX) | `transformMathBrackets` → `$$...$$` |
| `\(...\)` | inline math (LaTeX) | `transformMathBrackets` → `$...$` |
| `\$` | literal dollar | remark-parse backslash-escape |
| `\begin{env}...\end{env}` | AMS environments | MathJax (only inside `$...$` / `$$...$$`) |

Bare AMS environments outside `$$..$$` are NOT recognized as math. YAGNI — writers wrap in `$$`.

### Code-segment agreement (cross-layer contract)

`transformMathBrackets` (renderer) and `findMathSegments` (editor) MUST share the same scanner for "what counts as code" — both call `listSegments(md)` which marks fenced blocks and inline code spans as `code` and skips them verbatim. If a third caller needs math awareness, it MUST also use `listSegments`. Diverging scanners means editor highlight and preview render disagree on the same source.

### Export self-containment

Export HTML MUST inline MathJax output (SVG + scoped `<style>`). No CDN URLs, no `<link stylesheet>`, no font URLs. rehype-mathjax's SVG output is naturally self-contained — preserve this. Tests in `renderMarkdown.test.ts` assert absence of `cdn.jsdelivr`, font-URL patterns, and `<link stylesheet>` in exported HTML.

### Export math crispness (font pin)

MathJax v3 SVG emits `width="Xex"` / `height="Yex"` in CSS `ex` units. `1ex` is the surrounding font's x-height, so the SVG's display pixel size is font-dependent. The in-app preview loads 'Sora' from Google Fonts via `@import`; the standalone export only loads 'Sora' when opened online (the `@import` is captured by `collectAppCss`). Offline or blocked loads fall back to a system font with a different x-height → SVG renders at a different pixel size → subpixel anti-aliasing looks blurry.

`MATHJAX_CONTAINER_CSS` (exported from `services/markdown/renderMarkdown.ts`) pins `mjx-container` to a system-font stack + explicit `font-size` so `1ex` resolves consistently regardless of whether 'Sora' loads. `HTML_STYLES` in `services/exportService.ts` MUST embed `MATHJAX_CONTAINER_CSS`. Math content is vector path data — `font-family` only affects the SVG's display dimensions, not glyph shapes.

The same rule also fixes the 1x-DPI (non-Retina) blur (option B, landed 2026-08-13). With the font pin alone, the SVG viewBox (~814×1058 internal units) is rasterized to ~13×17 device pixels on a 1x screen — a 60x downsample that reads as blurry subpixel anti-aliasing. The fix is two CSS declarations: `font-size: 28px` on `mjx-container` (renders the SVG at ~26×34 CSS px → ~26×34 device px on a 1x screen, 4x the pixel count) and `zoom: 0.5` on `mjx-container svg` (collapses layout and paint back to the original ~13×17 visual size in one pass, so the SVG rasterizes at the pre-zoom 28px resolution and stays crisp). `shape-rendering: geometricPrecision` + `text-rendering: geometricPrecision` are retained as cheap rasterizer hints. `zoom` is Chromium-only — Tauri's webview and Chrome (the two export-HTML targets) are both Chromium, so this covers the real surfaces; Firefox/Safari ignore `zoom` and fall back to the 28px font-size rendering (larger but still crisp, no downsample). The non-Chromium upgrade path (transform: scale + inline-block wrapper with negative-margin compensation) is deliberately not built — reopens vertical-align and line-height compensation for zero current gain. Tests in `renderMarkdown.test.ts` assert the SVG uses `ex` units (documents the root cause), that `MATHJAX_CONTAINER_CSS` sets `font-family` + `font-size`, that the rule sets `shape-rendering` + `text-rendering` to `geometricPrecision`, and that the rule sets `font-size: 28px` + `zoom: 0.5` (the option-B fix).

### Streaming (chat)

Chat does NOT call `useEffect` to re-typeset math on content append. rehype-mathjax renders SVG at parse time, so the existing per-segment `useMemo([value])` cache in `MessageContent` re-parses the trailing (growing) text segment naturally. Do not add `typesetPromise`-based re-render — it's the wrong mental model for SVG output.

### Chunked/full render parity (large docs)

`MarkdownPreview` splits large bodies into blank-line chunks (`chunkMarkdown.ts`) and renders each chunk through the SAME pipeline (`markdownPipeline.ts`), padding each chunk with `\n` × (startLine − 1) so parser positions are body-absolute, then passing `sourceLineOffset: frontmatterLineCount` so `data-source-line` stamps are doc-absolute. The contract:

- The top-level child sequence of a chunked render and a full render must carry the SAME tagged blocks with the SAME doc-absolute `data-source-line` values, in order, with no content dropped or duplicated. This is what cursor-sync block queries, gap compensation, word selection and writeback walk — they must not be able to tell the modes apart.
- Chunk children are hoisted as DIRECT children of `.md-preview` (no wrapper DOM). Unmounted chunks render as inert `div.md-chunk-spacer[data-md-chunk]` (no `data-source-line`, `aria-hidden`, height = last measured or line-arithmetic estimate). Spacers are invisible to every consumer that queries blocks or gaps.
- A measured spacer reproduces the replaced chunk's full flow contribution, not just its border-box height. The per-chunk measurement records the unzoomed CSS-px distance from the FIRST rendered child's border-box top (the leading `.md-blank-gap` in sync mode, else the first block) to the LAST child's border-box bottom, plus the computed top margin of that first child and bottom margin of that last child. `MarkdownPreview` writes all three inline on the spacer. Without the margins, block margin collapse differs between a mounted chunk and its height-only spacer (reading mode has no gap divs; heading margins are much larger than paragraph margins), so every window change shifts content and the anchor correction visibly rewrites `scrollTop` — the scroll flicker reported for large docs. Never-measured chunks keep the old line-arithmetic estimate.
- Late content growth inside a mounted chunk (a lazy image gets its height, a font swaps in) changes the chunk's measured box with no scroll or window event. `useWindowedChunks` observes the preview root with a ResizeObserver. In reading mode the callback restores the visible reader anchor by its content-space drift synchronously (ResizeObserver runs after layout but before paint), then schedules the window walk so the measured spacer box picks up the new height. In split mode it bumps `layoutVersion`, which re-runs `usePreviewCursorSync` into its drift-correction-only path (same inputs → never re-assert the cursor alignment). A stale measured box would make the chunk's later unmount replace it with a wrong-height spacer and jump everything below.
- Static `.md-blank-gap` heights may DIVERGE between modes exactly where the full render's arithmetic cannot see unpositioned nodes (mjx-containers, invisible link reference definitions, raw-tag fallback splices with an empty component map): the full render overcounts those lines as blanks; the per-chunk arithmetic counts the real blanks (the chunker knows the spanning regions). No consumer reads static gap heights — runtime gap compensation (`planGapHeights`) pins every following block to the editor's line grid in both modes. A doc whose last chunk renders only unpositioned content (trailing display math) has no trailing EOF gap in chunked mode; the cursor-past-EOF extension then works on the last present gap after the last stamped block.
- Link reference definitions resolve document-wide in CommonMark — per-chunk parses cannot see them — so any doc with a reference definition NEVER chunks (`chunkDoc.hasReferenceDefinitions` opt-out; conservative Phase A call).
- Chunking activates only above BOTH thresholds (> 200 chunks AND body > 100 KB) — below them the render path is byte-identical to the historical single pass.

`fullRender?: boolean` (default false) forces the full single-pass render above the thresholds. `exportService.renderMarkdownToHtmlViaDom` and `PresentationOverlay` MUST pass `fullRender: true` — export extracts innerHTML after settle (spacers would export as empty divs) and presentation mounts the whole doc for its own scrolling. Live preview panes stay windowed.

### Selection comments

Externally opened documents (absolute or home-relative paths) get the same
Markdown and HTML comments as vault documents, with no vault required: the
previews gate on `isExternalPath(filePath) || vaultRoot`, and WorkArea treats
both as commentable. Their comments live machine-locally under
`~/.folyn/external-comments/`, keyed by the resolved absolute path, so nothing
is written next to the external document. Because external tabs survive vault
switches, `commentStore.resetForVault()` keeps external threads, loaded flags,
pending saves and in-flight loads; vault purge/delete/migrate helpers skip
external paths.

Only the active Markdown preview should observe document selection changes.
Listen for release in the capture phase, including releases in the preview
padding. A selection may settle after release. Coalesce the notifications
in an animation frame, skip indexing during drag, and cancel pending work
when parking a pane. A late notification must leave an open composer intact.

In `MarkdownPreview.toolbar.test.tsx`, render the floating UI alongside the
preview. Verify the button fits at the bottom edge and opens a focused input.
Checking the stored quote alone misses toolbar placement and interaction bugs.
Anchor pointer selections at release coordinates in viewport pixels. Preserve the
point until late selection events settle. Keyboard selection uses range geometry.
An embedded file preview cannot own the parent document’s comment controls.

Paint table selections on `selectionchange` during the drag, including in
read-only previews and the table focus view. Use one Custom Highlight over
the selected text, including for entire rows. Leave padding and empty cells
unpainted. Keep the DOM selection intact for copying and suppress native
painting only on the selected table when the Highlight API is available.
After release, a comment draft keeps the same text highlight while the
composer has focus. Clear stale marks when the selection shrinks,
the draft changes or the pane is parked. In WebKit, drag from column one
into the middle of column three, then into the next row. Check for a blue
strip in the last cell's padding both before and after mouseup.

The comment text index separates
columns with tabs and rows with newlines. Keep the synthetic separators out of
the endpoints when converting between DOM ranges and comment offsets.

### Image stability in the windowed preview

- `VaultImage.tsx` caches the resolved src and natural dimensions per document
  reference (`filePath` + `assetBase` + resolver presence + `src`) for the
  session. Plain relative/absolute local paths resolve synchronously in the
  state initializer, so re-mounting a chunk never paints a raw (invalid in
  Tauri) `src` frame before the effect re-resolves it.
- On `load`, cache `naturalWidth`/`naturalHeight`. Subsequent mounts pass
  `width`/`height` attributes plus `data-intrinsic-size` (CSS `height:auto`)
  so the browser reserves the aspect-ratio box before the bytes arrive.
  `ResizableMedia` takes the cached natural width as its fallback layout width
  when the source line has no persisted width marker (`intrinsicWidth`).
  Do not replace an explicit raw-HTML width/height, and do not trust
  `naturalWidth` 0 (broken/SVG-less images).
- Windowed previews pass `imageLoading: 'eager'` through
  `buildPreviewComponentMap`; the chunk window already bounds how many images
  are mounted, and lazy-loading inside that band only makes them pop in while
  scrolling. Full-render/export/live call sites keep lazy loading.
- A first-ever image load still changes layout because its size is unknown.
  The ResizeObserver anchor correction above keeps the visible reader anchor
  steady; the dimension cache prevents the shift from repeating on every
  chunk re-mount.

### Preview alignment

The preview pipeline enables `remarkBreaks` only with cursor sync, when `blankGap` is provided. In reading mode soft line breaks reflow at the available width. CommonMark hard breaks and raw source block newlines render as `<br>` in either mode. Source line stamps still use the original source positions.

`remarkSourceListNumbers` promotes a whole-line `~~N. text~~` continuation at the same indentation as its ordered list item. A whole-line struck bullet such as `~~- text~~` may also start a list. A Setext heading becomes a list only when every content line is a struck bullet and the underline is a single dash. The dash remains an empty item. Keep struck bullets with adjacent list items when chunking.

The plugin moves the opening tildes behind the marker in the parser input and keeps line and character offsets intact. Each item has its own source line for cursor sync and ordered markers use the source number. Live editing uses the same prefix rule to align the marker and item text. A keyboard-placed collapsed caret on that line reveals its original Markdown. Pointer placement keeps the rendered marker.

`rehypeProseAlignment` sets `data-justify-cjk` on ordinary root paragraphs, quotation paragraphs, tight list text and individual paragraphs in loose lists when more than half their letters are Han or kana. Count each block independently of the app's UI language. Preserve explicitly aligned paragraphs, literal raw-tag blocks and preformatted `blockquote.run-result` output. Nested lists start with normal alignment and opt in independently. An unaligned table body cell needs at least 16 Han or kana characters and a two-thirds majority to keep short labels compact. Column alignment declared in Markdown takes precedence. Use CSS `text-autospace` for mixed-script spacing so selection, copy and search offsets still match the rendered text.

Use `text-wrap-style: pretty` only on ordinary root paragraphs without `data-justify-cjk`. In WebKit the extra words moved to the last line can leave large gaps between Han characters in the preceding justified line. Keep the reading page inset scoped to the standalone preview and live editor. Split preview uses the editor grid and embedded previews use their host spacing.

In justified preview paragraphs and list items, let inline code wrap with `word-break: break-all`, including inside links and emphasis. With `overflow-wrap: anywhere` alone, WebKit can move an entire identifier to the next line and stretch the preceding CJK text across the column. Keep this rule local to the marked block so nested lists choose their own wrapping behavior.

For rectangular Markdown tables, `rehypeProseAlignment` derives `data-md-widths` from visible cell text, independent of links, alignment and formatting. `TableColumn` measures the longest explicit line with `displayWidth`, bounds isolated outliers using the second largest body value, and caps the preferred width at 24em. Leave spans and rich media to native layout. Preserve the numeric width list in the live sanitizer and refresh on commit, never on each draft keystroke.

Reading, live and focus share `applyTableLayout`. Tables align with the text column initially. Only the width control on a top-level table may set `data-wide` and use that pane’s gutters. Hover and keyboard focus reveal controls without resizing. Keep inline width and the separate focus overlay independent. Measure the pane outside the zoomed element and convert to local units once. WebKit applies zoom twice to container units inside a zoomed frame, so observe its local content width without measuring individual cells. Reduce padding before wrapping descriptions, then short fields. Keep original font size, explicit GFM alignment and full text. At minimum width scroll inside `.md-table-wrap` only. Do not insert a wrapper between the preview and its scroll container.

In table focus, keep both axes on the same frame for sticky headers. Offer a first-column pin only when that frame overflows and the first column occupies less than half its width. Escape restores focus without scrolling the source. The live grid commits the draft before opening and shows a read-only copy of sanitized cells. Preserve the original table, source lines and TSV copy.

Shared table styles reserve one line of content height in empty cells through a CSS `:empty::after` block. A blank row keeps its height when a live cell draft opens or closes.

---

## Patterns

### Pattern: String-level preprocessing over micromark extension

**Problem**: remark-math doesn't recognize `\[..\]` / `\(..\)`. The "proper" fix is a custom micromark extension.

**Solution**: A ~30-line string-level preprocessor (`transformMathBrackets`) walks the doc, skips code regions verbatim (via shared `listSegments`), and replaces `\[..\]` → `$$..$$` / `\(..\)` → `$..$` on text segments only.

**Why**: micromark extensions are 200+ lines of state-machine definition for a syntax transformation that is a 6-line regex on text segments. The preprocessor is the smallest viable diff. Tradeoffs documented in a `ponytail:` comment.

### Pattern: Collapse `\n` adjacent to inline math (`unwrapInlineMath`)

**Problem**: With cursor sync on, `MarkdownPreview` uses `remark-breaks`, which converts soft `\n` to `<br>`. When the user writes inline math on its own line for source readability (`text\n$x^2$\ntext`), remark-breaks inserts `<br>` before and after the math, pushing it onto its own visual line. The user reports this as "inline math shouldn't directly line-break".

**Solution**: A ~30-line string-level preprocessor (`unwrapInlineMath`) runs after `transformMathBrackets`. It reuses `findMathSegments` (already code-aware, distinguishes inline vs display) to locate inline math segments, then collapses a single `\n` (with optional surrounding whitespace) immediately adjacent to an inline math segment into a single space. `\n\n` (paragraph break) is preserved; display math (`$$..$$` / `\[..\]`) is untouched.

**Why**: the user's source convention — writing inline math on its own line for editing clarity — is reasonable; the rendering should not punish it. A custom remark plugin walking mdast would be larger; the segment-based pass reuses the existing scanner and is ~30 lines. `renderMarkdownToReact` calls it internally; `MarkdownPreview.tsx` (which has its own pipeline) calls it explicitly. The fix is a no-op for callers that don't use `remark-breaks` — a `\n` that would collapse to a space anyway now collapses one step earlier.

### Pattern: Show unknown raw-HTML tags as literal text (`rehypeShowRawTags`)

**Problem**: `rehypeRaw` (MarkdownPreview-only pipeline) parses raw HTML into real hast elements, so a machine-oriented marker like `<workflow-state>…</workflow-state>` renders as an invisible DOM custom element — the tag itself vanishes, only inner text shows.

**Solution**: `rehypeShowRawTags` (components/file-types/markdown/rehypeShowRawTags.ts) runs immediately AFTER `rehypeRaw` and BEFORE `rehypeHighlight`/`rehypeMathjax`. Any element whose tagName is neither a known HTML/SVG tag nor in `extraKnownTags` is spliced open: `[text("<tag attrs>"), ...children, text("</tag>")]` — tags become literal text, children keep normal rendering. Newlines render as `<br>` both inside the spliced content and between sibling spliced tags. A level that splices an unknown tag preserves newlines in its direct text children. Code text sits inside `pre>code`, outside that sibling pass.

**Contract**:

- `MarkdownPreview.tsx` passes `extraKnownTags: Object.keys(componentMap)` — container directives (`:::name` → `<name>`, remark-directive-rehype) are mapped to React components by tagName in `previewComponentMap`, so ALL componentMap keys MUST be in extraKnownTags or the directive structure is destroyed (regression: cursor-sync tabs tests fail on `[data-hides-inactive]` = null).
- `mjx-container` is emitted by `rehypeMathjax` AFTER this plugin — never whitelisted, never affected. Do not move this plugin after `rehypeMathjax`.
- `style`/`script` filtering stays at React level (previewComponentMap) — only known tags, unaffected.
- Unregistered directive names have no component → render as literal text (same rule as raw HTML).
- Content INSIDE an unknown tag renders as RAW SOURCE (inner markdown like `**bold**` stays literal): the transformer reads the vfile (`file.value` = the exact preprocessed string passed to `processSync` — positions and value index the same string) and splices `src.slice(firstChild.position.start.offset, lastChild.position.end.offset)`. Fallback (no vfile / missing offsets): recursive rendering. extraKnownTags elements never take this path.
- TWO-STAGE design: blank lines inside an unknown-tag region terminate CommonMark HTML blocks (inner markdown parses as separate root nodes), so a hast-only pass can't reach it. Stage 1 `remarkCollapseUnknownTagRuns` (right after remarkParse, same extraKnownTags) walks ROOT children: an html node that is a lone open tag (single-line OR first line of a multi-line node) triggers a forward scan for the same-name close — a lone close-tag `html` node, OR a PARAGRAPH whose trailing inline html child is that close tag (type-7 closes CANNOT interrupt a paragraph, so `tag close directly after a paragraph line` parses as INLINE html; missing this case left the element open to EOF and stage 2 synthesized a stray close at the doc end). The run becomes ONE paragraph of raw source (vfile slice; text + break children, blank lines preserved; position spanning open-start→close-end for the blank-gap contract). Stage 2 (hast) handles no-blank-line blocks, inline tags, unmatched tags. Self-contained single-node regions are scanned but find no close → stage 2.
- STYLING (uniform): root-level unknown-tag regions — from EITHER stage — render as `p.md-raw-tag-block` (stage 2 wraps the spliced run in a positioned `p`; stage 1's collapsed paragraph is a `p` too), so blank-line and no-blank-line regions look identical. Inline/nested tags use `span.md-raw-tag`. The classes are INERT hooks — visual styling was tried and removed (用户觉得不好看); plain text rendering. If styling returns, add CSS next to the `.md-preview` rules in `index.css` using theme vars (`--font-mono`, `--surf`, `--brd`, `--acc`) so dark mode works.
- CURSOR-SYNC LAYOUT: `.md-preview .md-raw-tag-block { line-height: var(--md-gap-line, 1.6em) }` (index.css, next to `.md-blank-gap`) — one source line per text line/br at the editor's measured line height, so the region's rendered height equals its editor line span. Same rate mechanism as the blank-line gaps.
- CURSOR-SYNC MAPPING (data-raw-line-span): the rehype plugin stamps `data-raw-line-span = end.line - start.line + 1` on root `p.md-raw-tag-block` (position-derived walk covers BOTH stages' output — do NOT stamp via stage-1 mdast `hProperties`: rehypeRaw's property round-trip renames `data-*` to camelCase `dataRawLineSpan` and the attr is lost). `usePreviewCursorSync.ts` reads it and, for such blocks ONLY: `lastSrcLine = blockSrcLine + span - 1` (the generic `blockLastSrcLine` blank-run scan terminates at the region's first INTERNAL blank → a mid-region cursor misdetected as "in gap" and the preview jumped past the whole region; same override in the container-promotion `tClose` check), and `alignPoint = blockOffset + clamp(cursorLine - blockSrcLine, 0, span-1) * (blockHeight / span)` — per-line exact, no editor metrics (the editor parser is directive- AND raw-tag-blind, so its block measurements mis-cover the region). Inline `span.md-raw-tag` is inside a normal paragraph — the enclosing paragraph's generic mapping covers it. Tests: `rehypeShowRawTags.test.ts` span assertions, `MarkdownPreview.cursorsync.test.tsx` mid-region cursor stays inside the block.
- The spliced open/close text nodes carry the source element's `position` — `rehypeBlankGap` advances `prevEndLine` for ANY positioned root node (not just `BLOCK_TAGS` elements), so raw-HTML blocks' source lines count as content, not blank lines (otherwise a tag block before a heading produced a large blank band in sync view).
- Known-tags whitelist (HTML + common SVG) lives in the plugin; parse5 ignores the self-closing slash on non-void tags, so `<foo/>` arrives as an OPEN tag absorbing trailing inline content — render what the parser saw, do not re-synthesize the slash.

**Why**: Smallest viable diff at tree level; no new dependency (hast-util-to-html), no source-regex preprocessing (code-block context makes that fragile). Tests: `rehypeShowRawTags.test.ts` (splice structure, br parity, attrs, nested, code-block untouched, extraKnownTags).

### Pattern: Reuse MarkdownPreview for export via hidden DOM

**Problem**: `exportService` needs HTML with the same rendering as preview (math, code, directives, image resolution).

**Solution**: `renderMarkdownToHtmlViaDom` mounts `MarkdownPreview` in a hidden DOM container, lets React render, then captures `container.innerHTML` + `collectAppCss()`. The export path inherits all preview behavior (math, scoped CSS, image resolution) for free.

**Why**: Two HTML renderers (one for preview, one for export) would drift. The hidden-DOM approach makes them structurally identical. It renders with `fullRender: true` (see the chunked/full parity contract — windowed spacers must never reach exported HTML).

### Pattern: Chunked windowed rendering for large markdown docs

**Problem**: Opening a 500 KB markdown doc parsed + reconciled the whole document at once — a multi-hundred-ms parse and a full DOM mount of ~15k elements dominated first-open latency (the markdown-large-file-open-lag report).

**Solution**: Four pieces, all under `components/file-types/markdown/`:

- `chunkMarkdown.ts` — O(lines) line scanner producing chunks that tile the body exactly (`startLine`, `lineCount`, `blankLinesAfter`, `hasReferenceDefinitions`). Chunk boundaries only ever sit on a real blank-line run, never inside a construct that spans blanks (fenced code, display math, HTML block runs, lists with loose items, tables, link reference definitions). An HTML block run is opened by a bare tag line (`^<tag` alone, attributes on the following lines) exactly like a complete `<tag …>` line — a multi-line raw-HTML tag is never split across chunks.
- `markdownPipeline.ts` — the exact plugin chain MarkdownPreview used to inline, extracted into `buildMarkdownPipeline(opts)` / `renderMarkdownBody(md, opts)` so full and chunked renders share ONE chain and can never diverge. This is NOT `services/markdown/renderMarkdown.ts` (the simpler shared chat/export chain without rehypeBlankGap/highlight/componentMap) — two chains remain, as they always were, but each is single-sourced.
- `useWindowedChunks.ts` — mounts chunks near the viewport (binary-search chunk-for-line, OVERSCAN 2 chunks/600px, one rAF recompute per mount change for convergence, scroll events coalesced to one recompute per frame). ALWAYS mounts the last chunk (EOF gap + scroll height). Zero-measured containers (jsdom, hidden) degrade to mounting all. `ensureChunkMountedForLine(docLine)` is the cursor-sync bridge and returns `true` when it staged a mount: a cursor line in an inter-chunk blank gap (a line that belongs to no chunk — `findChunkForLine` misses) mounts BOTH neighbor chunks via `chunksToMountForLine` (exported pure function) so the sync's target scan always finds a block at or around the cursor. `mountVersion` re-triggers the sync effect after the mount commits. Measured chunk boxes (height + first/last block margins) live in a map keyed by chunk IDENTITY (`startLine` + text — the same key the per-chunk element cache uses) and are pruned during render when the chunk array changes: an in-place edit drops only the edited chunk's measurement (its spacer falls back to the line-arithmetic estimate on that render) and keeps every unchanged chunk's measured box. The old design — index-keyed map cleared in a `useEffect([chunks])` AFTER the render — kept the edited chunk's stale height through the render (wrong spacer) and reset ALL unmounted spacer geometry on every debounced parse flush while typing.
- Per-chunk output cache in `MarkdownPreview` keyed by render-affecting inputs (component-map key, frontmatter, sync mode, gap offset/totalLines, startLine) with the chunk text stored for verification — typing re-parses only the chunks whose text or position changed.
- `usePreviewCursorSync.ts` request gate — the sync effect re-runs on EVERY `mountVersion` bump (the window changes constantly while the READER scrolls). A completed request whose inputs (cursor line + viewport metrics, editor lineHeight, selection, parsed content, sync-target) are unchanged is a NO-OP: the reader's scroll position survives window churn. (Before the gate, every mount-only re-run re-asserted the alignment — with the cursor's chunks unmounted the target scan found nothing and jumped the preview to the top.) A request whose mount is still pending (staged by `ensureChunkMountedForLine`) writes NO scroll/highlight and retries on the next `mountVersion` against committed DOM — no alignment against stale DOM. The `restoringScroll`/hidden guards run BEFORE the mount bridge: during PreviewPane's scroll-restore hold a cursor move mounts nothing (otherwise mount → rAF unmount → mount… ran as a frame-rate loop).
- `usePreviewCursorSync.ts` drift correction — a mountVersion-only re-run of a COMPLETED request corrects by the aligned block's CONTENT-SPACE drift (`rect.top − container.top + scrollTop`, a scroll-invariant: reader scrolling never changes it, spacer→chunk swaps above do). `scrollTop += drift` restores the aligned screen position without re-running the alignment — the reader who scrolled away is NOT snapped back (their drift measures 0; a reader far past the target has it unmounted → skipped), and off-screen mounts no longer make their content jump (the correction doubles as scroll anchoring). The anchor re-bases to the post-correction offset (the drift moved the block's content position permanently; keeping the old anchor over-corrects cumulatively). `requestRef` records the aligned element + its content offset + its post-write screen top; the correction skips when the element is disconnected/hidden, and — the SCREEN gate — when the screen position is already steady (content-space drift with a steady screen top means the browser's NATIVE CSS scroll anchoring compensated the same shift in the same layout pass; correcting on top of it double-compensates, one visible jump per mounted chunk). The pre-mount band makes this correction a rarely-firing SAFETY NET (coverage gaps: tall viewports over the cap, wrap under-estimates) rather than the primary mechanism — the user-visible flicker (闪动) of a correction chain was the report that motivated the pre-mount.
- `useWindowedChunks.ts` pre-mount band, JUMP-gated — `ensureChunkMountedForLine(docLine)` stages the cursor's chunks, and — only when the anchor chunk (the one at/after the cursor line, where the sync's alignment target lives) is NOT yet mounted, i.e. a real jump — the whole post-alignment band around them: ±(min(viewport,1200) + 600)×1.5 ESTIMATE-space px. The alignment writes scrollTop and lands the viewport on a region whose chunks are still never-measured estimate spacers; the window walk mounts them a frame later and every estimate→real swap shifts everything below — the just-written alignment breaks and corrections hard-jump scrollTop to restore it, visibly (闪动). Pre-mounting the band first means the swaps happen BEFORE the alignment reads geometry: it lands on final geometry, nothing moves after, and the scroll arrives at real content instead of spacer blankness popping in. The walk trims the band's excess on its next run (measured heights are identity-cached — the trim's swaps are height-neutral). The jump gate exists because the sync effect re-runs on every input change (every keystroke, every editor-scroll frame) while the walk's trim keeps removing the band's excess between runs — unconditional staging re-mounts ~70 chunks at keystroke rate (the reported 变卡). With a mounted anchor (typing, small scrolls) the targets alone suffice: geometry above is measured or height-cached, and residual swaps fall to the drift correction / native scroll anchoring. Estimate-space coverage under-covers when real heights run SHORTER than estimates (extreme soft-wrap compression) — those residuals fall to the drift correction.
- `useWindowedChunks.ts` pinning — the chunks `ensureChunkMountedForLine` last resolved (the cursor's chunk + its gap successor, ≤2) are PINNED and survive every window rotation, like the last chunk. A window walk that read pre-correction rects (or pre-scroll rects) must not unmount the sync's drift-anchor block: once unmounted, the anchor element is dead — the remounted block is a different node and the correction goes permanently blind (observed in the windowed suite as alignment drifting to +200 px and sticking). Costs ≤2 chunks of memory; the pin re-resolves by LINE on every recompute so re-chunking can't strand stale indices.

**Why**: no wrapper DOM (direct children keep every DOM walker's contract), no post-hoc stamping pass (padding + offset make stamps come out doc-absolute), shared pipeline (parity by construction). Measured on a 500 KB synthetic doc: chunking 2.1 ms; first-window (40 chunks) render 146 ms vs 517 ms for the full single pass — plus the DOM-mount savings jsdom cannot measure.

### Outline navigation in reading mode

Register each preview root with the source-line bridge. The outline can
show new text before the debounced preview parse commits. Hold the latest
requested heading until the rendered version matches, even if the old
document has a heading at that line.

Align to the zoomed heading scroll margin. Use the same inset with a small
rounding tolerance for the active outline item so adjacent subheadings
cannot take over. Keep the destination aligned through initial reflow for
up to one second, stopping on reader input or a newer jump. Near EOF add
only the missing scroll room to the reading column and release it when the
reader scrolls back into the normal range. Keep normal bottom padding and
split cursor sync unchanged.

Route `navigateToHeadingLine(container, line)` through the windowed preview that owns the outline. The source list includes headings with no DOM node. Scrolling to the closest mounted block cannot force a distant chunk to mount. Use the source-line bridge to stage the target band, then scroll the exact heading in the layout effect. Two clicks can share a staged band before React commits. Keep the latest request pending until that band is in the DOM. Smooth scrolling across estimated spacers can miss the target by multiple screens.

Cache measured spacer boxes (height, plus first/last block margins) in unzoomed CSS pixels. In reading mode, capture the first visible block before trimming the window and compensate its movement before paint. Exact spacer geometry should make that correction a no-op for measured chunks; it remains the safety net for never-measured estimates. Skip compensation during scroll restoration or reader movement. A reduction in the maximum scroll position can clamp the old position during the swap. Account for this near EOF. Split mode already has its own cursor anchor.

`MarkdownPreview.windowed.test.tsx` exercises adjacent distant clicks in one render and a spacer swap with block margins. In WebKit, check repeated jumps near EOF at different reading zooms. The heading must stay visible when the document ends too soon to align it at the top.

### Pattern: Pre-paint cursor sync (layout-effect timing + hook order)

**Problem**: the sync effect ran as a passive `useEffect` — post-paint. Tauri's macOS webview (WKWebView) has NO native CSS scroll anchoring, so every chunk swap rendered one VISIBLE drifted frame (estimate→real height swap shifts everything below it), and the correction landed a paint later: one visible jump per first-visit chunk swap while scrolling a large doc (the reported 闪动, alignment visibly “效果不好"). Jumps were worse: the pending-mount write-nothing path painted the spacer/old position first, then the band + alignment landed across several paints.

**Solution**: two placements, both load-bearing:

- The sync effect in `usePreviewCursorSync.ts` is a `useLayoutEffect`. Every path it takes — the code-block uncap on highlight change, `ensureChunkMountedForLine` (a setState from a layout effect re-renders synchronously, still pre-paint), the mountVersion-only drift correction, the alignment `scrollTop` write — now lands in the SAME paint as the geometry change it answers. The drifted intermediate frame never paints. This also removes the one-frame lag the follow-along scroll had behind the editor during continuous scrolling.
- `MarkdownPreview.tsx` calls `usePreviewCursorSync` AFTER the gap-compensation `useLayoutEffect`. Layout effects within one component run in HOOK ORDER: called before it (the old position), the sync measured the PRE-compensation static gap heights (the frontmatter leading gap is re-pinned to the grid by compensation) and wrote a wrong `scrollTop` (observed: 40 = the SkillMetaCard height the leading gap must absorb — `MarkdownPreview.cursorsync.shortdoc.test.tsx` "frontmatter" is the ordering's regression test). After it, the sync measures post-compensation geometry; both effects still run before paint, so compensated gaps + aligned `scrollTop` ship in one paint.

The unmount-cleanup effect stays a passive `useEffect` (no timing need). jsdom cannot observe paint order — both effect types flush inside `act()` — so the timing contract is verified on the real WKWebView device; the hook ORDER is what the jsdom suites pin (the frontmatter test).

---

## Gotchas

### Preview block margins are coupled to `.md-blank-gap`

Top-level flow blocks (`p`, `ul`/`ol`, `table`, `pre`/`.code-block-wrapper`,
`blockquote`, callout) all use `margin: 0 0 1em`. In split mode
`rehypeBlankGap` inserts `.md-blank-gap` between blocks, and its
`margin: -1em 0 0` cancels the preceding block's bottom margin so the gap
alone defines the inter-block space (the editor's descent rate). Changing a
block's bottom margin without changing the gap's negative margin (or vice
versa) shifts every synced block. `:first-child` gap keeps `margin-top: 0`
(nothing above to cancel). Headings keep their own top margin — runtime gap
compensation (`gapCompensation.ts`) measures and absorbs it.

Chunked spacers join this contract: `.md-preview > .md-chunk-spacer` uses the
same `margin: -1em 0 0` (and `:first-child { margin-top: 0 }`) so a
spacer↔chunk mount/unmount swap at the same position does not shift the
content below it by 1em.

Code blocks with a fence language render a `.code-block-header` (label +
actions) above `.code-block-inner`. Cursor sync is unaffected: both the
wrapper and its inner `<pre>` carry the same `data-source-line`, the selection
loop picks the later (`<pre>`) element, and `codeBlockAlignPoint` measures the
`<pre>` rect — so the header sits outside the measured block. The 420px cap
lives on `.code-block-inner` only, so the header is never clipped.

Reading-surface tokens `--doc-bg` / `--doc-fill` / `--doc-line` exist only for
the reading surface. `.doc-surface` is applied by every editor host: the
EditorPane body (ALL file types, incl. VersionHistoryContentView), the markdown
PreviewPane `.prev-body`, the knowledge `TopicReader` root `.kb-reader` (reading
and edit views share it), and the extension file view (`fileViewCapability.tsx`
editor wrapper + markdown `.prev-body`; non-markdown previews stay unstyled);
`exportService.ts` `LIGHT_THEME_VARS` / `DARK_THEME_VARS` must define them too.

### Live caret sizing

Keep fixed caret heights and vertical translations scoped to editors without
`.cm-markdown-live`. CodeMirror measures each caret via `coordsAtPos` and
counter-scales the cursor layer under zoom. A forced `1em` height stays
constant on screen while the text grows. In WebKit, verify the visible
caret's top and height against the measured rectangle within 1 CSS pixel
at a wrapped prose line end, inside code and in a heading at 100% and 150%.

### Opening a live code block

Keep the preview header, gutter and bottom inset aligned with the opening
fence, numbered source lines and closing fence. Reserve the preview's height
while its React root is empty. Otherwise switching between two blocks can
temporarily collapse the one above the pointer.

Use CodeMirror's scroll handler for the edit button's selection only. Compare
the widget and opening fence in viewport coordinates and divide the offset
by `view.scaleY` before changing `scrollTop`. A separate measurement write can
be undone by CodeMirror's subsequent scroll anchoring. Verify the block top
and first code glyph in WebKit, including a previously selected blank line,
switching between blocks at 150% zoom and a partially visible header.

### Live selection paints rendered blocks, not source

Do not gate rendered block/table widgets or inline source markers on pointer
selection. Pointer placement and pointer selections are a reading gesture: they
must not replace a widget with raw Markdown, reveal syntax markers, or change
document height. Inline marker reveal is gated by the inline reveal mode (see
`file-type-editors.md` → "Live editing and reading share"): `pointer` hides all
markers, `keyboard` reveals only collapsed carets, and `format` (an explicit
formatting command owning a contained selection) may reveal that selection.
A range selection never reveals source in pointer/keyboard mode.

Rendered blocks are atomic replacements, so CodeMirror's selection layer paints
underneath them. Block/table/inline-preview hosts carry `data-live-from` /
`data-live-to`; the shared live-source extension toggles `.cm-live-selected`
when a non-empty selection overlaps, and CSS paints one inert `::after` veil in
`--rd-sel` at `z-index: 0`. Controls inside a block (edit buttons, table menu,
code actions) keep a higher z-index. The inline-preview host uses the same
selection token as a background.

- The effective selection color is `--rd-sel` for inline text, widgets and
  reading preview. An unfocused live editor dims selection by tone only
  (`color-mix` background / veil opacity); never by changing geometry or
  content.
- Hide the native DOM-selection mirror across the live `.cm-content` with a
  transparent `::selection !important`. CodeMirror's own `hideNativeSelection`
  only covers descendants of `.cm-line`; block widget hosts are not inside one,
  so a copied CM selection also highlighted the rendered table/callout/code
  interiors and produced patchy selection. Re-enable native selection only
  inside a focused descendant (`.cm-content :focus::selection,
  .cm-content :focus ::selection`) so selecting text inside a focused rendered
  code block still shows, matching CM's policy. The visible flow selection is
  CM's drawn layer plus the block veil.
- The inline-decoration ViewPlugin skips selection-only refreshes while the
  reveal mode is `pointer`; a mode change or an active reveal mode refreshes.
  Selection-only transactions do not rebuild block/table state fields. Focus
  changes never recompute live decorations.
- The selected veil is pointer-transparent. Do not use it to block cell edits
  or block action buttons.

### Live line surfaces must paint below CM's selection layer

`drawSelection()` (always on) paints selection rectangles in
`.cm-selectionLayer` at **z-index -1** inside `.cm-scroller` (`position:
relative; z-index: 0` — the stacking context; layer order formula in
@codemirror/view 6.41: `(above ? 150 : -1) - pos`). CSS painting order puts any
**in-flow line `background` ABOVE that layer** — so an opaque background painted
directly on a live-mode `.cm-line` (`.cm-live-code-source`, `.cm-live-quote`)
fully hides the selection highlight over those lines. State is correct but
visually broken: the first Mod-a inside a code block selected the whole block
invisibly (only the caret visibly jumped to the block's last line), and the
fall-through `selectAll` highlighted everything EXCEPT the block — the exact
"Cmd+A 不能全选/选中代码块之外的内容" bug.

Rules for live-mode line surfaces:

- Paint the surface on the line's `::before` — `content: '';
  `position: absolute; inset: 0; z-index: -2` — with `position: relative` and
  **z-index auto** on the line itself. A z-indexed line would create its own
  stacking context and trap the `::before` above the selection layer,
  re-hiding the selection.
- Move the line's borders onto the `::before` too (they paint with the
  surface) and compensate the padding the old border reserved
  (`padding-inline: calc(16px + 1px)` etc.) so text offsets stay identical.
  `.cm-live-rule::before` is the line-level pseudo-element precedent.
- **Any** line-level background paints above the selection layer, including
  CodeMirror's own `.cm-activeLine` tint — keep
  `index.css`'s `.cm-wrapper .cm-activeLine { background: transparent !important; }`
  covering quote/code lines (an earlier `:not(.cm-live-quote,
  .cm-live-code-source)` exclusion existed only to protect the line-level fills
  this pattern removed; leaving it in lets the active-line tint re-hide the
  selection on the caret's line).
- Known ceiling: inline token/chip backgrounds (`.cm-live-code` chips, math
  tokens) still paint above the selection layer over their small inline box.
  Accepted — CM's drawSelection design for inline decorations.

### Preview double-click word selection

`MarkdownPreview` installs `installPreviewWordSelection(root)` from
`previewWordSelection.ts`; the returned cleanup removes all listeners and the
pending animation frame. Only left-button mousedown with `detail === 2` on
preview text is intercepted; ordinary drag selection, triple clicks, and
interactive controls retain native behavior.

Do not use `Range.expand('word')` here: captured WKWebView selections expanded
to a bare newline, painted as a full-width highlight. Resolve the glyph under
the pointer using `caretRangeFromPoint` and the preceding glyph's rectangles,
then use `Intl.Segmenter` word boundaries. A caret on a glyph's right half sits
after that glyph; segmenting its offset directly can choose the next word or
whitespace. Inline formatting shares word boundaries; nested blocks and `br`
separate them. Ranges must stay inside the owning preview.

Hold the word through `selectionchange` until the animation frame after
mouseup/dblclick: native selection changes can run after event dispatch.
Release on the next mousedown, blur, and unmount. Regression coverage lives in
`MarkdownPreview.selection.test.tsx` (logged newline expansion and lifecycle)
and the task's `selection-browser.mjs` (actual WebKit/Chromium glyph hit testing
and double clicks). jsdom cannot verify browser layout or physical input.

> **Warning**: `text \\[x\\] end` (markdown `\\` = literal backslash, writer meant `\` + `[x\]` text) is misread as `\[x\]` math by `transformMathBrackets`. Rare in prose. Accept the tradeoff; do not add a full LaTeX parser for this edge case.

> **Warning**: Editor and renderer can disagree on `\\$x$` — editor's `(?<!\\)` lookbehind in `findMathSegments` treats `\\$` as escaped (no highlight on following `$x$`), while remark-parse treats `\\` as literal `\` and renders `$x$` as math. Rare. Documented ceiling.

> **Warning**: The editor's math highlight and fold service scan a bounded WINDOW, not the whole doc (per-keystroke whole-doc materialization was the large-file keystroke-lag root cause). The highlighter scans the view's visible ranges (viewport-scoped decorations — off-viewport math is unhighlighted until scrolled in); the fold service scans the run (maximal block of non-blank lines) around the queried line and gates on the cursor's line before any string materialization. The SAME `findMathSegments` scanner runs on the window slice — the code-segment agreement contract holds per window. Ceilings: display math containing a blank line is not matched across the gap (the renderer splits it into two blocks anyway — micromark math flow ends at a blank line, so the editor agrees with the preview MORE than the old whole-doc scan did); a window starting inside a long fenced code block with internal blank lines can't see the fence's opening marker — math-looking text there may highlight (cosmetic) and folds are refused via a fence-marker-in-run guard; runs >1000 lines never fold. Regression coverage in `MarkdownMathExtension.test.ts` (fold ranges, viewport-restricted decorations, no-whole-doc-materialization spies).

> **Warning**: MarkdownPreview's `<style>` filter uses `text.includes('mjx-')` heuristic to let MathJax's scoped CSS through. A user-authored raw `<style>` containing the substring `mjx-` would leak past. Threat model is local-first user markdown, not untrusted remote content; Tauri CSP already allows `unsafe-inline`. Accept.

> **Warning**: A call site that extracts preview DOM (`innerHTML`, PDF print, presentation) or drives its own scrolling over the whole document MUST pass `fullRender: true` to MarkdownPreview — windowed spacers are empty divs by design. Live preview panes must NOT pass it (that is the entire point of windowing).

> **Warning**: Scroll-restore / deep-link into a chunked doc lands on spacer estimates until the scroll event's rAF recompute mounts the real chunks (PreviewPane restore runs per-frame rAF for its own settle window). Under-estimated spacer heights can flash once when restoring deep into an unvisited region — accepted Phase A risk; measured heights persist per chunk thereafter (identity-keyed — an in-place edit resets only the edited chunk's measurement, so typing mid-doc while scrolled elsewhere does not shift the reading position).

---

## Don't

### Don't: Add a second `unified()` chain for math in chat/export

```typescript
// WRONG — chat hand-rolls its own math pipeline
useMemo(() => {
  return unified()
    .use(remarkParse)
    .use(remarkMath)
    .use(...)  // drift from MarkdownPreview's chain
    .processSync(value);
}, [value]);
```

**Why it's bad**: Two chains drift; math renders differently in chat vs preview; bugs reproduce in only one site.

**Instead**: Call `renderMarkdownToReact(value, opts)` from `services/markdown/renderMarkdown.ts`. The chain lives in one place.

### Don't: Use MathJax async `typesetPromise` for streaming re-render

```typescript
// WRONG — adding useEffect to re-typeset chat on append
useEffect(() => {
  MathJax.typesetPromise([ref.current]).then(...);
}, [value]);
```

**Why it's bad**: rehype-mathjax renders SVG at parse time (sync). `typesetPromise` is for runtime CHTML output, not the build-time SVG path used here. Adding it creates double-render flicker.

**Instead**: Trust `useMemo([value])` re-parse — the SVG comes out of the pipeline already rendered.

---

## Tests Required

- `services/markdown/renderMarkdown.test.ts` — pipeline behavior: inline/display math, `\[..\]`/`\(..\)`, AMS env, code-skip, `\$` escape, export self-containment (asserts no `cdn.jsdelivr` / font URL / `<link stylesheet>`)
- `editor/extensions/MarkdownMathExtension.test.ts` — token classes for `$..$` / `$$..$$` / `\[..\]` / `\(..\)`, code-skip (fenced + inline), `\$` not treated as math open, decoration updates on doc change, fold ranges (single/multi-line `$$..$$` / `\[..\]`, inline-only and cursor-outside → null), viewport-restricted decorations, no-whole-doc-materialization (toString/sliceString spies)
- `components/file-types/markdown/chunkMarkdown.test.ts` — chunk tiling (exact source text, no overlap, blank gaps really blank), boundary placement for every construct that spans blank lines (fences, math, HTML runs, loose lists, tables), reference-definition detection
- `components/file-types/markdown/markdownPipeline.test.tsx` — chunk/full render parity: strict child-sequence equality for docs without unpositioned nodes; stamped-entry (tag + doc-absolute line + text) equality for docs with them (math, directive fallback, reference defs — see the parity contract for why static gaps legitimately diverge there)
- `components/file-types/markdown/MarkdownPreview.chunked.test.tsx` — component level: jsdom zero-measured degrade-to-all, chunked-vs-full stamp equality, `fullRender` bypass, below-threshold identical render, per-chunk cache (one pipeline invocation for an in-place edit). The doc must exceed BOTH thresholds — a ~37k doc silently runs the full path (add a length assertion so the suite fails if the fixture shrinks below the chunked gate).
- `components/file-types/markdown/useWindowedChunks.test.ts` — unit level: `chunksToMountForLine` bridges inter-chunk blank gaps (both neighbors), pre-frontmatter and past-EOF lines.
- `components/file-types/markdown/MarkdownPreview.windowed.test.tsx` — component level with a stubbed mini layout engine (per-block rects + a measured scroller): real windows, reader-scroll survival (request gate), restore-hold mounts nothing (guard order), gap cursor line mounts both neighbors and aligns into the neighborhood, in-place edit preserves measured spacers of unchanged chunks and drops the edited one's, the jump-gated pre-mount band (boosted never-measured heights above the target; the alignment converges AND scrollTop is stable after the alignment write — no correction chain, the 闪动 regression; and a NEARBY cursor move does not re-stage the band — the 变卡 regression; mutation-checked: disabling the band's loops OR its jump gate goes red), and the residual drift correction (SHRUNK heights — real ≪ estimate, so the estimate-space band under-covers and chunks still mount after the alignment; converges via the correction; mutation-checked: disabling correctAlignmentDrift goes red). Assertions wait for convergence, not a fixed time, because the rAF walks are load-dependent. Slow (jsdom layout walk is O(children²) per recompute) — per-test timeouts are tens of seconds by design.

Assertion points:
- `transformMathBrackets` skips fenced code blocks (line starts with `` ``` ``)
- `transformMathBrackets` skips inline code spans (between backticks)
- `transformMathBrackets` does NOT touch `\$` (remark-parse handles)
- `unwrapInlineMath` collapses single `\n` adjacent to inline math into a space, preserves `\n\n` paragraph breaks, leaves display math alone, skips code regions
- With `remark-breaks` in the pipeline, inline math on its own line (`text\n$x$\ntext`) produces no `<br>` adjacent to `<mjx-container>`
- Exported HTML has zero `cdn.jsdelivr`, zero `https://fonts.gstatic`, zero `<link rel="stylesheet"`
- `findMathSegments` and `transformMathBrackets` agree on code-vs-text boundaries for the same source

---

## Wrong vs Correct

### Wrong

```typescript
// chat/MessageContent.tsx — hand-rolled unified chain
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';
// ... 6 more imports

const render = (value: string) =>
  unified()
    .use(remarkParse)
    .use(remarkMath)
    .use(remarkRehype)
    .use(rehypeMathjax)
    .use(rehypeStringify)
    .processSync(value).result;
```

### Correct

```typescript
// chat/MessageContent.tsx — uses shared pipeline
import { renderMarkdownToReact } from '@/services/markdown/renderMarkdown';

// ponytail: renderMarkdownToReact is sync (processSync) and MathJax SVG
// output is self-contained — no useEffect re-typeset needed for streaming.
const render = (value: string) => renderMarkdownToReact(value, { ... });
```

---

## Related

- `desktop/frontend/file-type-editors.md` — how file types register editors
- `desktop/frontend/component-guidelines.md` — component composition patterns

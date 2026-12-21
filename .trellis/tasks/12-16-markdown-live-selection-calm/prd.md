# Markdown live editing: calm, selection-stable surface

Redesign the live Markdown editing surface so reading, selecting and writing do not fight each other. Today selection, focus changes and cursor moves trigger wide layout swaps: markers appear, tables and code blocks collapse to source, selection overlays disappear behind rendered blocks. The result is flicker and unsightly selected content.

## Goals

1. **Selection never rewrites the document surface.** A non-collapsed selection keeps rendered typography, tables and rich blocks. Pointer clicks and drags never reveal inline syntax; only keyboard-placed collapsed carets and explicit formatting commands can, and only explicit actions switch a block to source editing.
2. **Source editing is intentional and stable.** Code, diagrams, formulas, images, containers and tables expose a clear "edit source" action. Source mode remains until the caret leaves the block or the user chooses Done/Preview; it is not cancelled by selecting.
3. **Selection is consistent across the whole live surface.** Text and rendered blocks share one calm selection veil; selected blocks stay visible and readable. Unfocused selection is quieter without changing layout.
4. **Syntax markers are secondary.** Revealed Markdown markers use a quiet syntax treatment and headings do not render delimiters at display scale.
5. **Find/navigation still reveals hidden targets.** Find jumps and outline jumps into a rendered table, container or code block open the block's source at the matched text.

## Non-goals

- No change to Markdown source syntax, rendering pipelines, reading view behavior or export.
- No new dependencies and no whole-project build.
- No animated text, no marquee, no layout transitions; selection and focus changes stay immediate.
- No change to plain source mode, non-Markdown editors or read-only views.

## Acceptance

- Dragging a selection across headings, inline formatting, tables, containers and code blocks changes only the selection highlight; rendered blocks remain mounted and selection is visible everywhere, including with Select All.
- Clicking or dragging inside a rendered table never swaps it to source. Editing a cell remains in-grid. Table source opens via the table menu, via a find jump, and closes on Preview table or when the caret leaves.
- A keyboard-placed collapsed caret inside a heading, emphasis span, link, list marker, quote or rule still reveals the relevant markers. A pointer-clicked caret, a pointer drag and any range selection do not. The link formatting command reveals the hidden destination it selects.
- Opening a table cell from a mouse click never scrolls the document, changes the CodeMirror selection or navigates from a nested rendered element. Canceling the cell mousedown keeps CodeMirror and native focus/scroll out of the grid while the draft textarea still takes the caret.
- The explicit source actions on code, diagram, math, image and container blocks open raw source in place; clicking outside (or moving the caret out) returns to the render. Mod-A on a focused rendered code block reveals its source with the block selected.
- Find jumping into hidden source (table/code/container/etc.) reveals the block at the match; ordinary selection behaves as above.
- Live-mode decorations, block state fields and table state stop recomputing on every selection change and on focus changes.
- Targeted tests cover the new selection, source-edit and find-reveal contracts; WebKit/Chromium visual check of selected rendered blocks and both themes; no whole-project build.

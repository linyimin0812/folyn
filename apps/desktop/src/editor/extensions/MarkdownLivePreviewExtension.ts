import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { StateEffect, type EditorState, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { findSection, headingSlug } from '@/components/file-types/markdown/linkPreviewModel';
import { classifyLinkHref } from '@/components/file-types/markdown/linkTarget';
import { readStruckListPrefix } from '@/components/file-types/markdown/remarkSourceListNumbers';
import { openFile } from '@/services/editorIoService';
import { openLinkByMode } from '@/services/externalLinks';
import { useEditorStore } from '@/store/editorStore';
import { isInlineDiffActive } from './InlineDiffExtension';
import { activeContainerBlocks } from './markdownLiveContainers';
import {
  currentMarkdownLiveSource,
  sameMarkdownLiveSource,
} from './markdownLiveSource';

type MarkdownNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;

/** The source and widget must agree on which fences have a numbered gutter. */
export function liveFence(state: EditorState, node: MarkdownNode) {
  if (node.name !== 'FencedCode') return null;
  const marks = node.getChildren('CodeMark');
  if (marks.length !== 2) return null;
  const info = node.getChild('CodeInfo');
  const language = info ? state.sliceDoc(info.from, info.to).trim().split(/\s+/, 1)[0] : '';
  const closing = state.doc.lineAt(marks[1].from);
  if (language.toLowerCase() === 'mermaid') return { kind: 'mermaid' as const, closing };
  return node.parent?.name === 'Document' ? { kind: 'code' as const, language, closing } : null;
}

const inlineStyles = new Map([
  ['Emphasis', { marker: 'EmphasisMark', style: 'cm-live-emphasis' }],
  ['StrongEmphasis', { marker: 'EmphasisMark', style: 'cm-live-strong' }],
  ['Strikethrough', { marker: 'StrikethroughMark', style: 'cm-live-strike' }],
  ['InlineCode', { marker: 'CodeMark', style: 'cm-live-code' }],
]);
const rawBlocks = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock', 'Table', 'Image', 'LinkReference']);
const hide = Decoration.replace({});
const syntax = Decoration.mark({ class: 'cm-live-syntax' });
const compositionFinished = StateEffect.define<null>();
export type InlineRevealMode = 'pointer' | 'keyboard' | 'format';

export function markdownFrontmatterEnd(doc: Text): number {
  if (!/^---\s*$/.test(doc.line(1).text)) return 0;
  for (let line = 2; line <= doc.lines; line++) {
    const { text, to } = doc.line(line);
    if (/^---\s*$/.test(text)) return to;
  }
  return 0;
}

function selectionReveals(
  state: EditorState,
  from: number,
  to: number,
  mode: InlineRevealMode,
): boolean {
  if (mode === 'pointer') return false;
  if (mode === 'keyboard') {
    return state.selection.ranges.some((range) => range.empty && range.head >= from && range.head <= to);
  }
  return state.selection.ranges.some((range) => range.from >= from && range.to <= to);
}

class ListMarker extends WidgetType {
  constructor(private readonly text: string, private readonly struck = false) { super(); }

  toDOM(view: EditorView): HTMLElement {
    const marker = view.dom.ownerDocument.createElement('span');
    marker.className = 'cm-live-list-marker';
    if (this.struck) marker.classList.add('cm-live-list-marker-struck');
    marker.textContent = this.text;
    marker.setAttribute('aria-hidden', 'true');
    return marker;
  }

  eq(other: ListMarker): boolean { return other.text === this.text && other.struck === this.struck; }
}

function struckListPrefix(state: EditorState, node: MarkdownNode): string | null {
  const line = state.doc.lineAt(node.from);
  const item = node.parent?.parent;
  const marker = item?.parent?.name === 'OrderedList' ? item.getChild('ListMark') : null;
  let delimiter: string | undefined;
  if (marker) {
    const markerLine = state.doc.lineAt(marker.from);
    if (line.number > markerLine.number && node.from - line.from === marker.from - markerLine.from) {
      delimiter = state.sliceDoc(marker.to - 1, marker.to);
    }
  }
  return readStruckListPrefix(line.text, node.from - line.from, node.to - line.from, delimiter);
}

class TaskCheckbox extends WidgetType {
  constructor(private readonly checked: boolean, private readonly label: string) { super(); }

  eq(other: TaskCheckbox): boolean { return this.checked === other.checked && this.label === other.label; }

  toDOM(view: EditorView): HTMLElement {
    const input = view.dom.ownerDocument.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-live-checkbox';
    input.checked = this.checked;
    input.setAttribute('aria-label', this.label);
    input.addEventListener('change', () => {
      const position = view.posAtDOM(input);
      const tree = syntaxTree(view.state);
      const marker = taskMarkerAt(tree.resolveInner(position, 1)) ?? taskMarkerAt(tree.resolveInner(position, -1));
      if (!marker || view.state.readOnly || isInlineDiffActive(view.state) || view.compositionStarted) {
        input.checked = this.checked;
        return;
      }
      view.dispatch({
        changes: { from: marker.from + 1, to: marker.to - 1, insert: input.checked ? 'x' : ' ' },
        userEvent: 'input',
      });
    });
    return input;
  }
}

function taskMarkerAt(node: MarkdownNode): MarkdownNode | null {
  if (node.name === 'TaskMarker') return node;
  return node.name === 'Task' ? node.getChild('TaskMarker') : null;
}

const bulletDecoration = Decoration.replace({ widget: new ListMarker('•') });
const blankLine = Decoration.line({ class: 'cm-live-blank' });

export function buildMarkdownLiveDecorations(
  state: EditorState,
  ranges: readonly { from: number; to: number }[],
  frontmatterEnd = markdownFrontmatterEnd(state.doc),
  revealMode: InlineRevealMode = 'pointer',
): { decorations: DecorationSet; atoms: DecorationSet } {
  if (isInlineDiffActive(state)) return { decorations: Decoration.none, atoms: Decoration.none };
  const marks: Range<Decoration>[] = [];
  const replacements: Range<Decoration>[] = [];
  const visited = new Set<string>();
  const headingBullets = new Map<number, string>();
  const blankLines = new Set<number>();
  const activeSource = currentMarkdownLiveSource(state);
  const inActiveSource = (from: number, to: number) => activeSource !== null
    && activeSource.from <= from
    && to <= activeSource.to;
  const isActiveFence = (node: MarkdownNode) => activeSource !== null
    && (activeSource.kind === 'code' || activeSource.kind === 'mermaid')
    && activeSource.from === state.doc.lineAt(node.from).from
    && node.to <= activeSource.to;

  function replace(from: number, to: number, decoration = hide) {
    if (to > from && to <= state.doc.lineAt(from).to) replacements.push(decoration.range(from, to));
  }

  function trailingSpace(to: number): number {
    const line = state.doc.lineAt(to);
    return to + (line.text.slice(to - line.from).match(/^[ \t]*/)?.[0].length ?? 0);
  }

  function style(from: number, to: number, className: string) {
    if (to > from) marks.push(Decoration.mark({ class: className }).range(from, to));
  }

  function showSyntax(from: number, to: number) {
    if (to > from) marks.push(syntax.range(from, to));
  }

  function codeSourceLines(node: MarkdownNode, firstVisible: number, lastVisible: number) {
    const first = state.doc.lineAt(node.from).number;
    const last = state.doc.lineAt(node.to).number;
    const numbered = liveFence(state, node)?.kind === 'code';
    for (let number = Math.max(first, firstVisible); number <= Math.min(last, lastVisible); number++) {
      let className = `cm-live-code-source${number === first ? ' cm-live-code-start' : ''}${number === last ? ' cm-live-code-end' : ''}`;
      if (numbered) className += ' cm-live-code-numbered';
      const attributes = numbered && number > first && number < last
        ? { 'data-code-line': String(number - first) } : undefined;
      marks.push(Decoration.line({ class: className, attributes }).range(state.doc.line(number).from));
    }
  }

  const tree = syntaxTree(state);
  // Rendered containers own their interior through the reading pipeline;
  // decorating inside one would overlap its block replacement.
  const activeContainers = activeContainerBlocks(state, activeSource);
  const inActiveContainer = (from: number, to: number) =>
    activeContainers.some((block) => from < block.to && block.from < to);
  let references: Map<string, string> | undefined;
  for (const range of ranges) {
    if (frontmatterEnd > 0 && range.to <= frontmatterEnd) continue;
    const firstVisible = state.doc.lineAt(Math.max(range.from, frontmatterEnd)).number;
    const lastVisible = state.doc.lineAt(range.to).number;
    for (let number = firstVisible; number <= lastVisible; number++) {
      const line = state.doc.line(number);
      if (line.text.trim() || blankLines.has(number) || selectionReveals(state, line.from, line.to, revealMode)) continue;
      let owner = tree.resolveInner(line.from, 1);
      while (owner.parent && !rawBlocks.has(owner.name)) owner = owner.parent;
      if (rawBlocks.has(owner.name)) continue;
      // 追加六：active 容器覆盖的行不隐藏空行（块由容器 widget 整体渲染）。
      if (inActiveContainer(line.from, line.to)) continue;
      // Raw source editing keeps every source line, including blank ones.
      if (inActiveSource(line.from, line.to)) continue;
      blankLines.add(number);
      marks.push(blankLine.range(line.from));
    }
    tree.iterate({
      from: Math.max(range.from, frontmatterEnd),
      to: range.to,
      enter(ref) {
        if (ref.name === 'Document') return;
        if (frontmatterEnd > 0 && ref.from < frontmatterEnd) return false;
        if (inActiveSource(ref.from, ref.to)) {
          if ((ref.name === 'FencedCode' || ref.name === 'CodeBlock') && isActiveFence(ref.node)) {
            codeSourceLines(ref.node, firstVisible, lastVisible);
          }
          return false;
        }
        // 追加六：与 active 容器相交的节点（含其子树）不加样式。
        if (inActiveContainer(ref.from, ref.to)) return false;
        if (ref.name === 'FencedCode' || ref.name === 'CodeBlock') {
          codeSourceLines(ref.node, firstVisible, lastVisible);
          return false;
        }
        if (rawBlocks.has(ref.name)) return false;
        const key = `${ref.name}:${ref.from}:${ref.to}`;
        if (visited.has(key)) return;
        visited.add(key);

        const isHeading = /^(?:ATX|Setext)Heading[1-6]$/.test(ref.name);
        const inline = inlineStyles.get(ref.name);
        const reveal = selectionReveals(state, ref.from, ref.to, revealMode);
        if (isHeading) {
          const headingLevel = ref.name.slice(-1);
          const markerNodes = ref.node.getChildren('HeaderMark');
          const firstLine = state.doc.lineAt(ref.from);
          if (ref.name === 'SetextHeading2' && markerNodes[0]) {
            const marker = markerNodes[0];
            const line = state.doc.lineAt(marker.from);
            if (line.text.trim() === '-') {
              const strikes = ref.node.getChildren('Strikethrough');
              const prefixes = strikes.map(node => struckListPrefix(state, node));
              if (strikes.length === line.number - firstLine.number && prefixes.every(prefix => prefix !== null)) {
                strikes.forEach((node, i) => headingBullets.set(node.from, prefixes[i]));
                marks.push(Decoration.line({ class: 'cm-live-list-item' }).range(line.from));
                if (selectionReveals(state, line.from, line.to, revealMode)) showSyntax(marker.from, line.to);
                else replace(marker.from, line.to, bulletDecoration);
                return;
              }
            }
          }
          const lastHeadingLine = ref.name.startsWith('Setext') && markerNodes[0]
            ? state.doc.lineAt(markerNodes[0].from).number - 1
            : firstLine.number;
          for (let line = firstLine.number; line <= lastHeadingLine; line++) {
            marks.push(Decoration.line({ class: `cm-live-heading cm-live-heading-${headingLevel}` }).range(state.doc.line(line).from));
          }
          if (!reveal) {
            for (const marker of markerNodes) {
              replace(marker.from, trailingSpace(marker.to));
              if (ref.name.startsWith('Setext')) {
                marks.push(Decoration.line({ class: 'cm-live-setext-mark' }).range(state.doc.lineAt(marker.from).from));
              }
            }
          } else {
            for (const marker of markerNodes) showSyntax(marker.from, marker.to);
          }
        } else if (ref.name === 'Blockquote') {
          const first = state.doc.lineAt(ref.from).number;
          const last = state.doc.lineAt(ref.to).number;
          for (let number = Math.max(first, firstVisible); number <= Math.min(last, lastVisible); number++) {
            const className = `cm-live-quote${number === first ? ' cm-live-quote-first' : ''}${number === last ? ' cm-live-quote-last' : ''}`;
            marks.push(Decoration.line({ class: className }).range(state.doc.line(number).from));
          }
        } else if (inline) {
          const delimiters = ref.node.getChildren(inline.marker);
          const start = delimiters[0];
          const end = delimiters.at(-1);
          if (start && end && start !== end) {
            const prefix = ref.name === 'Strikethrough' && ref.node.parent?.name === 'Paragraph'
              ? struckListPrefix(state, ref.node) : headingBullets.get(ref.from);
            const showSource = reveal;
            const contentFrom = prefix && !showSource ? ref.from + prefix.length : start.to;
            if (prefix) marks.push(Decoration.line({ class: 'cm-live-list-item' }).range(state.doc.lineAt(ref.from).from));
            style(contentFrom, end.from, inline.style);
            if (!showSource) {
              if (prefix) {
                const marker = new ListMarker(prefix.slice(2).trimEnd().replace(/\)$/, '.').replace(/^[-+*]$/, '•'), true);
                replace(ref.from, contentFrom, Decoration.replace({ widget: marker }));
                replace(end.from, end.to);
              } else {
                for (const delimiter of delimiters) replace(delimiter.from, delimiter.to);
              }
            } else {
              for (const delimiter of delimiters) showSyntax(delimiter.from, delimiter.to);
            }
          }
        } else if (ref.name === 'Link' || ref.name === 'Autolink') {
          const [start, end] = ref.node.getChildren('LinkMark');
          if (start && end && end.from > start.to) {
            if (!ref.node.getChild('URL')) {
              references ??= referenceTargets(state, tree);
              if (!references.has(linkLabel(state, ref.node))) return;
            }
            style(start.to, end.from, 'cm-live-link');
            const hideMarkers = !reveal && state.doc.lineAt(start.from).number === state.doc.lineAt(ref.to).number;
            if (hideMarkers) {
              replace(start.from, start.to);
              replace(end.from, ref.to);
            } else {
              showSyntax(start.from, start.to);
              showSyntax(end.from, ref.to);
            }
          }
        } else if (ref.name === 'QuoteMark') {
          const line = state.doc.lineAt(ref.from);
          if (selectionReveals(state, line.from, line.to, revealMode)) showSyntax(ref.from, trailingSpace(ref.to));
          else replace(ref.from, trailingSpace(ref.to));
        } else if (ref.name === 'ListMark') {
          const line = state.doc.lineAt(ref.from);
          const item = ref.node.parent;
          const task = item?.getChild('Task');
          const list = item?.parent?.name;
          if (list === 'BulletList' || list === 'OrderedList') {
            marks.push(Decoration.line({ class: task ? 'cm-live-list-item cm-live-task-item' : 'cm-live-list-item' }).range(line.from));
            // 12-05 — every line of the item's range indents like the item:
            // Lezer puts lazy-continuation lines (`~~2. …~~` under a `1.`
            // item, wrapped lines) inside the ListItem, and the reading <li>
            // indents all of them. The continuation class is separate from
            // cm-live-list-item so the marker line's own class stays the
            // one the between-items adjacency selector targets. Line
            // classes are unconditional (only marker replacement is
            // caret-gated) — rendered items keep their indentation.
            const last = item ? state.doc.lineAt(item.to).number : line.number;
            for (let number = Math.max(line.number + 1, firstVisible); number <= Math.min(last, lastVisible); number++) {
              // A container widget inside the item renders those lines itself.
              const continued = state.doc.line(number);
              if (inActiveContainer(continued.from, continued.to)) continue;
              const className = task ? 'cm-live-list-continuation cm-live-task-item' : 'cm-live-list-continuation';
              marks.push(Decoration.line({ class: className }).range(continued.from));
            }
          }
          const revealListMarker = selectionReveals(state, line.from, line.to, revealMode);
          if (!revealListMarker) {
            if (task) replace(ref.from, trailingSpace(ref.to));
            else if (list === 'BulletList') replace(ref.from, trailingSpace(ref.to), bulletDecoration);
            else if (list === 'OrderedList') {
              const marker = new ListMarker(state.sliceDoc(ref.from, ref.to).replace(/\)$/, '.'));
              replace(ref.from, trailingSpace(ref.to), Decoration.replace({ widget: marker }));
            }
          } else {
            showSyntax(ref.from, trailingSpace(ref.to));
          }
        } else if (ref.name === 'TaskMarker') {
          const line = state.doc.lineAt(ref.to);
          if (selectionReveals(state, line.from, line.to, revealMode)) {
            showSyntax(ref.from, trailingSpace(ref.to));
          } else {
            const checked = state.sliceDoc(ref.from + 1, ref.to - 1).toLowerCase() === 'x';
            const label = state.sliceDoc(ref.to, line.to).trim() || state.sliceDoc(ref.from, ref.to);
            replace(ref.from, trailingSpace(ref.to), Decoration.replace({ widget: new TaskCheckbox(checked, label) }));
          }
        } else if (ref.name === 'HorizontalRule') {
          const line = state.doc.lineAt(ref.from);
          marks.push(Decoration.line({ class: 'cm-live-rule' }).range(line.from));
          if (selectionReveals(state, line.from, line.to, revealMode)) showSyntax(ref.from, ref.to);
          else replace(ref.from, ref.to);
        }
      },
    });
  }

  return { decorations: Decoration.set([...marks, ...replacements], true), atoms: Decoration.set(replacements, true) };
}

function linkAt(view: EditorView, event: MouseEvent): MarkdownNode | null {
  if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return null;
  const target = event.target instanceof Element ? event.target.closest('.cm-live-link') : null;
  if (!target) return null;
  const position = view.posAtDOM(target);
  let node = syntaxTree(view.state).resolveInner(position, 1);
  while (node.parent && node.name !== 'Link' && node.name !== 'Autolink') node = node.parent;
  return node.name === 'Link' || node.name === 'Autolink' ? node : null;
}

function normalizeLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toUpperCase();
}

function linkLabel(state: EditorState, link: MarkdownNode): string {
  const [start, end] = link.getChildren('LinkMark');
  if (!start || !end) return '';
  const refLabel = link.getChild('LinkLabel');
  const rawLabel = refLabel && refLabel.to - refLabel.from > 2
    ? state.sliceDoc(refLabel.from + 1, refLabel.to - 1)
    : state.sliceDoc(start.to, end.from);
  return normalizeLabel(rawLabel);
}

function urlText(state: EditorState, url: MarkdownNode): string {
  return state.sliceDoc(url.from, url.to).replace(/^<(.*)>$/, '$1').replace(/\\([^\w\s])/g, '$1');
}

function referenceTargets(state: EditorState, tree: ReturnType<typeof syntaxTree>): Map<string, string> {
  const targets = new Map<string, string>();
  tree.iterate({ enter(ref) {
    if (ref.name === 'Paragraph' || rawBlocks.has(ref.name) && ref.name !== 'LinkReference') return false;
    if (ref.name !== 'LinkReference') return;
    const key = ref.node.getChild('LinkLabel');
    const target = ref.node.getChild('URL');
    if (key && target) {
      const label = normalizeLabel(state.sliceDoc(key.from + 1, key.to - 1));
      if (!targets.has(label)) targets.set(label, urlText(state, target));
    }
    return false;
  } });
  return targets;
}

function linkDestination(state: EditorState, link: MarkdownNode): string {
  const url = link.getChild('URL');
  if (url) return urlText(state, url);
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  return referenceTargets(state, tree).get(linkLabel(state, link)) ?? '';
}

function openLiveLink(view: EditorView, href: string, filePath: string): boolean {
  if (!href || (/^[a-z][\w+.-]*:/i.test(href) && !/^(https?|mailto|tel|ftp):/i.test(href) && !/^[a-z]:[\\/]/i.test(href))) return false;
  const target = classifyLinkHref(href, filePath);
  if (target.kind === 'anchor') {
    const section = findSection(view.state.doc.toString(), href.slice(1));
    let position = section ? view.state.doc.line(section.line).from : undefined;
    if (position === undefined) {
      let fragment = href.slice(1);
      try { fragment = decodeURIComponent(fragment); } catch { /* Keep the source fragment. */ }
      const slug = headingSlug(fragment);
      const tree = ensureSyntaxTree(view.state, view.state.doc.length, 50) ?? syntaxTree(view.state);
      tree.iterate({ enter(ref) {
        if (position !== undefined) return false;
        if (!/^SetextHeading[12]$/.test(ref.name)) return;
        const mark = ref.node.getChild('HeaderMark');
        if (mark && headingSlug(view.state.sliceDoc(ref.from, mark.from).trim()) === slug) position = ref.from;
      } });
    }
    if (position !== undefined) {
      view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'start' }) });
      view.focus();
    }
  } else if (target.kind === 'file') {
    const name = target.path.split(/[\\/]/).at(-1) || target.path;
    const activeTabId = useEditorStore.getState().activeTabId;
    void openFile(target.path, name, { forceNew: true, background: true, insertAfterTabId: activeTabId ?? undefined });
  } else {
    openLinkByMode(target.url, target.url);
  }
  return true;
}

const liveFormatting = ViewPlugin.fromClass(class {
  decorations: DecorationSet = Decoration.none;
  atoms: DecorationSet = Decoration.none;
  private frontmatterEnd: number;
  private paused = false;
  private revealMode: InlineRevealMode = 'pointer';
  pointerDown = false;

  constructor(view: EditorView) {
    this.frontmatterEnd = markdownFrontmatterEnd(view.state.doc);
    this.refresh(view);
  }

  private refresh(view: EditorView) {
    const { decorations, atoms } = buildMarkdownLiveDecorations(view.state, view.visibleRanges, this.frontmatterEnd, this.revealMode);
    this.decorations = decorations;
    this.atoms = atoms;
  }

  update(update: ViewUpdate) {
    const previousReveal = this.revealMode;
    for (const transaction of update.transactions) {
      if (transaction.isUserEvent('input.format')) this.revealMode = 'format';
      else if (transaction.isUserEvent('select')) {
        // Clicking inside a selection can produce a generic DOM 'select'
        // before CM's 'select.pointer'. Revealing syntax between those two
        // hits moves the text under the mouse and changes the final range.
        this.revealMode = this.pointerDown || transaction.isUserEvent('select.pointer') ? 'pointer' : 'keyboard';
      }
    }
    if (update.docChanged && (this.frontmatterEnd === 0 || update.changes.touchesRange(0, this.frontmatterEnd))) {
      this.frontmatterEnd = markdownFrontmatterEnd(update.state.doc);
    }
    if (isInlineDiffActive(update.state) !== isInlineDiffActive(update.startState)) {
      this.paused = false;
      this.refresh(update.view);
      return;
    }
    if (update.view.compositionStarted) {
      this.decorations = this.decorations.map(update.changes);
      this.atoms = this.atoms.map(update.changes);
      this.paused = true;
      return;
    }
    const sourceChanged = !sameMarkdownLiveSource(currentMarkdownLiveSource(update.startState), currentMarkdownLiveSource(update.state));
    const revealChanged = previousReveal !== this.revealMode;
    const selectionRelevant = update.selectionSet && this.revealMode !== 'pointer';
    if (this.paused || update.docChanged || revealChanged || selectionRelevant || update.viewportChanged || sourceChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.paused = false;
      this.refresh(update.view);
    }
  }
}, {
  decorations: (plugin) => plugin.decorations,
  eventObservers: {
    mousedown(event) { this.pointerDown = event.button === 0; },
    mouseup() { this.pointerDown = false; },
    // A drag can end outside the editor.
    keydown() { this.pointerDown = false; },
    blur() { this.pointerDown = false; },
    compositionend(_event, view) {
      requestAnimationFrame(() => {
        if (view.plugin(liveFormatting)) view.dispatch({ effects: compositionFinished.of(null) });
      });
    },
  },
  provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atoms ?? Decoration.none),
});

export function markdownLivePreviewExtension(filePath: string) {
  return [
    EditorView.editorAttributes.of({ class: 'cm-markdown-live' }),
    liveFormatting,
    EditorView.domEventHandlers({
      mousedown(event, view) { return linkAt(view, event) !== null; },
      click(event, view) {
        const link = linkAt(view, event);
        return link ? openLiveLink(view, linkDestination(view.state, link), filePath) : false;
      },
    }),
  ];
}

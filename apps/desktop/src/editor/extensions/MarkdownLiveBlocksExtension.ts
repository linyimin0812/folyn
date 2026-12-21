import { createElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useMermaidSvg } from '@folyn/container-extensions';
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, Prec, RangeSet, StateEffect, StateField, type EditorState, type Extension, type Range, type SelectionRange } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, runScopeHandlers, type DecorationSet } from '@codemirror/view';
import { renderMarkdownBody } from '@/components/file-types/markdown/markdownPipeline';
import { buildPreviewComponentMap } from '@/components/file-types/markdown/previewComponentMap';
import { readSourceWidth } from '@/components/file-types/markdown/mediaResize';
import { resolveAssetBase, resolveAssetRef } from '@/components/file-types/previewPath';
import i18n from '@/i18n';
import { renderMarkdownToReact } from '@/services/markdown/renderMarkdown';
import { useVaultStore } from '@/store/vaultStore';
import { isInlineDiffActive } from './InlineDiffExtension';
import { liveFence, markdownFrontmatterEnd } from './MarkdownLivePreviewExtension';
import { findMathSegmentsInWindow } from './MarkdownMathExtension';
import { activeContainerBlocks } from './markdownLiveContainers';
import {
  currentMarkdownLiveSource,
  markdownLiveSourceIntersects,
  sameMarkdownLiveSource,
  selectionCoversRange,
  setMarkdownLiveSource,
} from './markdownLiveSource';

interface SourceRange { from: number; to: number }

type BlockPreviewRange = SourceRange & {
  block: boolean;
} & (
  | { kind: 'math' }
  | { kind: 'image'; width: number | null }
  | { kind: 'mermaid'; diagram: string; width: number | null }
  | { kind: 'code'; language: string; lineCount: number }
  | { kind: 'container'; base: number }
);
type BlockPreview = BlockPreviewRange & { source: string };

function LiveDiagram({ source, width }: { source: string; width: number | null }) {
  const { svg, error } = useMermaidSvg(source);
  const [asset, setAsset] = useState<{ svg: string; url: string } | null>(null);
  useEffect(() => {
    if (!svg) return;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    setAsset({ svg, url });
    return () => URL.revokeObjectURL(url);
  }, [svg]);
  if (error) return createElement('div', { className: 'docmd-diagram-error', role: 'status' },
    createElement('pre', { className: 'docmd-diagram-error-message cm-live-block-error' }, error),
    createElement('pre', { className: 'docmd-diagram-source' }, createElement('code', null, source)),
  );
  if (!asset || asset.svg !== svg) {
    return createElement('div', { className: 'docmd-diagram-loading', role: 'status' }, i18n.t('common:common.renderingDiagram'));
  }
  return createElement('div', { className: 'docmd-diagram', style: width ? { width } : undefined },
    createElement('img', {
      src: asset.url, alt: 'Mermaid', className: 'cm-live-diagram',
    }),
  );
}

function LiveImage({ filePath, src, alt, width }: { filePath: string; src?: string; alt?: string; width: number | null }) {
  const vaultRoot = useVaultStore((state) => state.currentVault?.basePath ?? '');
  const [resolved, setResolved] = useState<{ source: string; url: string } | null>(null);
  const remote = src && /^(?:https?:|data:image\/)/i.test(src) ? src : undefined;

  useEffect(() => {
    if (!src || remote) return;
    let active = true;
    void Promise.resolve()
      .then(() => resolveAssetRef(decodeURIComponent(src), filePath, vaultRoot))
      .then((path) => {
        if (active) setResolved({ source: src, url: convertFileSrc(path) });
      })
      .catch(() => {
        if (active) setResolved({ source: src, url: '' });
      });
    return () => { active = false; };
  }, [filePath, remote, src, vaultRoot]);

  const url = remote ?? (resolved?.source === src ? resolved?.url : undefined);
  return url ? createElement('img', { src: url, alt, loading: 'lazy', width: width ?? undefined }) : createElement('span', null, alt);
}

/** 12-05 — strip up to `base` leading spaces/tabs from every CONTENT line
 *  of a container's source. The scanner accepts fences indented up to 3
 *  spaces beyond the enclosing list item's content column and records that
 *  column as the block's base; remark-directive's own window caps at 3, so
 *  the reading view only builds the container when the fences sit near
 *  column 0 of the rendered slice. Every non-blank line of a scanned
 *  container range is indented at or beyond the base (the scanner ends the
 *  range at the first non-blank, shallower line), so this removes exactly
 *  the container's own indentation and leaves content indentation intact.
 *  Whitespace-only lines keep their bytes: they are blank either way for
 *  the parse, and leaving them alone makes strip∘restore the identity, so
 *  a write-back never drifts trailing-space-only lines. */
export function stripContainerIndent(source: string, base: number): string {
  if (base <= 0) return source;
  return source
    .split('\n')
    .map((line) => (line.trim() ? line.slice(Math.min(/^[ \t]*/.exec(line)?.[0].length ?? 0, base)) : line))
    .join('\n');
}

/** 12-05 — the write-back inverse: re-prefix every non-blank line with the
 *  container's base indentation so the fences stay inside the enclosing list
 *  item (and newly inserted lines — code results, width comments — land
 *  inside the container instead of terminating it). Blank lines stay empty:
 *  padding them would churn unrelated doc bytes on every write-back, and a
 *  blank line is blank either way. */
export function restoreContainerIndent(source: string, base: number): string {
  if (base <= 0) return source;
  const prefix = ' '.repeat(base);
  return source
    .split('\n')
    .map((line) => (line.trim() ? prefix + line : line))
    .join('\n');
}

/** research/live-zoom-cursor-fix.md 追加六 — a container directive rendered
 *  through the FULL reading pipeline (buildPreviewComponentMap: container
 *  components + links + VaultImage + CodeBlockWrapper + TableFocusWrap),
 *  pixel-identical to the reading view. Interactions that write back (image
 *  resize, code write-back) flow through onChangeRef → the editor source.
 *  12-05: the doc slice keeps the container's list indentation; remark only
 *  builds containers whose fences sit near column 0 of the slice they parse,
 *  so render (and the componentMap's contentRef, which write-backs index)
 *  works on the stripped source and onChange restores the indentation. */
function ContainerLivePreview({ source, base, filePath, onChange }: { source: string; base: number; filePath: string; onChange?: (next: string) => void }) {
  const vaultRoot = useVaultStore((state) => state.currentVault?.basePath ?? '');
  const [assetBase, setAssetBase] = useState('');
  const stripped = base > 0 ? stripContainerIndent(source, base) : source;
  // Same ref pattern as MarkdownPreview: content/onChange change per edit,
  // but the componentMap must not rebuild for them — the pre/img wrappers
  // read the live values through the refs instead of closure capture.
  const contentRef = useRef(stripped);
  contentRef.current = stripped;
  const writeBack = onChange ? (next: string) => onChange(restoreContainerIndent(next, base)) : undefined;
  const writeBackRef = useRef(writeBack);
  writeBackRef.current = writeBack;

  useEffect(() => {
    let cancelled = false;
    void resolveAssetBase(filePath, vaultRoot)
      .then((base) => { if (!cancelled) setAssetBase(base.replace(/\/+$/, '')); })
      .catch(() => { /* keep the empty base; assets resolve later */ });
    return () => { cancelled = true; };
  }, [filePath, vaultRoot]);

  const componentMap = useMemo(() => buildPreviewComponentMap({
    filePath, assetBase, contentRef, onChangeRef: writeBackRef, frontmatterLineCount: 0,
  }), [filePath, assetBase, vaultRoot]);

  return renderMarkdownBody(stripped, { sourceLineOffset: 0, componentMap });
}

function renderBlock(preview: BlockPreview, filePath: string, onChange?: (next: string) => void): ReactNode {
  if (preview.kind === 'mermaid') {
    return createElement(LiveDiagram, { source: preview.diagram, width: preview.width });
  }
  if (preview.kind === 'container') {
    return createElement(ContainerLivePreview, { source: preview.source, base: preview.base, filePath, onChange });
  }
  if (preview.kind === 'code') {
    return renderMarkdownBody(preview.source, {
      sourceLineOffset: 0,
      componentMap: {
        pre: ({ children }: { children?: ReactNode }) => createElement('div', { className: 'code-block-wrapper' },
          preview.language && createElement('div', { className: 'code-block-header' },
            createElement('span', { className: 'code-block-lang' }, preview.language),
          ),
          createElement('div', { className: 'code-block-inner' },
            createElement('div', { className: 'code-line-numbers', 'aria-hidden': true },
              Array.from({ length: preview.lineCount }, (_, i) => createElement('span', { className: 'code-ln', key: i }, i + 1)),
            ),
            createElement('div', { className: 'code-block-scroll' }, createElement('pre', null, children)),
          ),
        ),
      },
    });
  }
  try {
    return renderMarkdownToReact(preview.source, {
      components: {
        p: ({ children }: { children?: ReactNode }) => children,
        img: ({ src, alt }: { src?: string; alt?: string }) => createElement(LiveImage, {
          src, alt, filePath, width: preview.kind === 'image' ? preview.width : null,
        }),
      },
    });
  } catch (error) {
    return createElement('span', { className: 'cm-live-block-error', role: 'status' },
      error instanceof Error ? error.message : i18n.t('editor:livePreview.renderError'));
  }
}

const blockMounts = new WeakMap<HTMLElement, { preview: BlockPreview; root: Root; observer?: ResizeObserver }>();

// Only handle the specific scroll request created by the edit button. This
// runs after measurement, in place of CM's normal viewport anchoring (which
// can move the clicked block when the previous selection changes height).
const codeEditTops = new WeakMap<SelectionRange, number>();
const keepCodeBlockInPlace = EditorView.scrollHandler.of((view, range) => {
  const top = codeEditTops.get(range);
  if (top === undefined) return false;
  codeEditTops.delete(range);
  const { node } = view.domAtPos(range.head);
  const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-live-code-start');
  if (!line) return false;

  const fence = line.getBoundingClientRect();
  const viewport = view.scrollDOM.getBoundingClientRect();
  const target = Math.max(viewport.top, Math.min(top, viewport.bottom - fence.height));
  const delta = (fence.top - target) / view.scaleY;
  if (Math.abs(delta) >= 1) view.scrollDOM.scrollTop += Math.round(delta);
  return true;
});

class BlockPreviewWidget extends WidgetType {
  constructor(private preview: BlockPreview, private filePath: string) { super(); }

  eq(other: BlockPreviewWidget): boolean {
    return this.preview.from === other.preview.from && this.preview.to === other.preview.to && this.sameContent(other);
  }

  private sameContent(other: BlockPreviewWidget): boolean {
    const a = this.preview;
    const b = other.preview;
    // base matters for containers: a same-length renumber of the enclosing
    // list marker (`- item` → `1. item`) keeps from/to/source identical but
    // moves the item's content column — a stale base would strip/restore the
    // wrong indentation.
    const base = (p: BlockPreview) => (p.kind === 'container' ? p.base : 0);
    return a.kind === b.kind && a.block === b.block && a.source === b.source && base(a) === base(b) && this.filePath === other.filePath;
  }

  updateDOM(dom: HTMLElement, _view: EditorView, previous: BlockPreviewWidget): boolean {
    const mount = blockMounts.get(dom);
    if (!mount || !this.sameContent(previous)) return false;
    mount.preview = this.preview;
    setLiveSelectionData(dom, this.preview);
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const preview = this.preview;
    const host = doc.createElement(preview.block ? 'div' : 'span');
    host.className = preview.block ? 'cm-live-block cm-live-block-' + preview.kind : 'cm-live-inline-preview';
    const display = doc.createElement(preview.block ? 'div' : 'span');
    // 追加六：容器走完整阅读管线，display 挂 md-preview 作用域，让内部的
    // p/ul/blockquote 等吃到阅读排版（容器扩展组件本身用内联样式，无作用域
    // 问题；双重 zoom 由 markdown-preview.css 的 live 规则中和）。
    display.className = 'cm-live-preview-display' + (preview.kind === 'container' ? ' md-preview' : '');
    setLiveSelectionData(host, preview);
    host.classList.toggle('cm-live-selected', selectionCoversRange(view.state, preview.from, preview.to));
    const button = doc.createElement('button');
    const label = i18n.t('editor:livePreview.editSource');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    if (preview.block) {
      button.className = 'cm-live-block-edit';
      button.textContent = label;
      button.title = label;
      host.append(display);
      if (preview.kind === 'code') {
        // Reserve the previous block's space until React mounts its preview.
        display.style.setProperty('--live-code-lines', String(preview.lineCount));
        display.tabIndex = -1;
        display.addEventListener('click', () => {
          const selection = doc.getSelection();
          if (!selection || selection.isCollapsed || !display.contains(selection.anchorNode)) {
            display.focus({ preventScroll: true });
          }
        });
        // Keep mouse gestures inside the widget: the mousedown still bubbles
        // to contentDOM and document-level listeners (CM's own handlers drop
        // widget events, but ancestor handlers can move focus or selection
        // before the click listener above focuses the display, leaving Mod-a
        // dead in real browsers). stopPropagation, not preventDefault, so the
        // native focus and drag-selection default actions stay intact.
        display.addEventListener('mousedown', (event) => event.stopPropagation());
        display.addEventListener('keydown', (event) => {
          // Guard narrows `event: Event` (union-receiver addEventListener falls
          // back to the non-generic overload) to KeyboardEvent for both
          // isComposing and runScopeHandlers — runtime keydown is always one.
          if (event instanceof KeyboardEvent && !event.isComposing && runScopeHandlers(view, event, 'live-code-block')) event.preventDefault();
        });
        const actions = doc.createElement('div');
        actions.className = 'cm-live-code-actions';
        const remove = doc.createElement('button');
        const removeLabel = i18n.t('editor:livePreview.deleteCodeBlock');
        remove.type = 'button';
        remove.className = 'cm-live-block-delete';
        remove.textContent = i18n.t('common:common.delete');
        remove.title = removeLabel;
        remove.setAttribute('aria-label', removeLabel);
        remove.addEventListener('mousedown', (event) => event.preventDefault());
        remove.addEventListener('click', () => {
          const current = blockMounts.get(host)?.preview;
          const { state } = view;
          if (current?.kind !== 'code' || state.readOnly || view.compositionStarted || isInlineDiffActive(state)) return;
          if (state.doc.sliceString(current.from, current.to) !== current.source) return;

          const { from, to } = codeSourceRange(state, current);
          view.dispatch({
            changes: { from, to: Math.min(to + 1, state.doc.length) },
            selection: { anchor: from },
            annotations: isolateHistory.of('full'),
            scrollIntoView: true,
            userEvent: 'delete',
          });
          view.focus();
        });
        actions.append(remove, button);
        host.append(actions);
      } else {
        host.append(button);
      }
    } else {
      button.className = 'cm-live-inline-edit';
      button.append(display);
      host.append(button);
    }
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      const current = blockMounts.get(host)?.preview;
      if (!current || view.state.doc.sliceString(current.from, current.to) !== current.source) return;
      const selection = EditorSelection.single(current.from);
      if (current.kind === 'code') codeEditTops.set(selection.main, host.getBoundingClientRect().top);
      view.dispatch({
        selection,
        scrollIntoView: true,
        effects: setMarkdownLiveSource.of({ from: current.from, to: current.to, kind: current.kind }),
      });
      view.focus();
    });
    // 追加六：容器内交互（图片拖宽 / 代码块写回）直接改 live 源。读取挂载
    // 点的当前范围（updateDOM 会推进 mount.preview），守卫失败则静默 no-op。
    const onChange = preview.kind === 'container' ? (next: string) => {
      const current = blockMounts.get(host)?.preview;
      if (!current || view.state.readOnly || view.compositionStarted || isInlineDiffActive(view.state)) return;
      if (view.state.doc.sliceString(current.from, current.to) !== current.source) return;
      view.dispatch({ changes: { from: current.from, to: current.to, insert: next }, userEvent: 'input' });
    } : undefined;
    const root = createRoot(display);
    root.render(renderBlock(preview, this.filePath, onChange));
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => view.requestMeasure());
    observer?.observe(display);
    blockMounts.set(host, { preview, root, observer });
    return host;
  }

  destroy(dom: HTMLElement) {
    const mount = blockMounts.get(dom);
    blockMounts.delete(dom);
    mount?.observer?.disconnect();
    if (mount) queueMicrotask(() => mount.root.unmount());
  }
}

function setLiveSelectionData(dom: HTMLElement, preview: BlockPreview): void {
  dom.dataset.liveFrom = String(preview.from);
  dom.dataset.liveTo = String(preview.to);
}

function codeSourceRange(state: EditorState, { from, to }: SourceRange): SourceRange {
  const opening = state.doc.lineAt(from);
  return {
    from: state.sliceDoc(opening.from, from).trim() ? from : opening.from,
    to: state.doc.lineAt(to - 1).to,
  };
}

function fencedCodeSourceAt(state: EditorState, position: number): SourceRange | null {
  const line = state.doc.lineAt(position);
  // The parser can leave whitespace outside the FencedCode node on both fence lines.
  const first = line.to - line.text.trimStart().length;
  const last = line.from + line.text.trimEnd().length;
  const probe = Math.min(last, Math.max(first, position));
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    let node: ReturnType<typeof tree.resolve> | null = tree.resolve(probe, side);
    while (node && node.name !== 'FencedCode') node = node.parent;
    const marks = node?.getChildren('CodeMark');
    if (node && marks?.length === 2) return codeSourceRange(state, { from: node.from, to: marks[1].to });
  }
  return null;
}

const selectCodeBlock = Prec.highest(keymap.of([{
  key: 'Mod-a',
  scope: 'editor live-code-block',
  stopPropagation: true,
  run(view) {
    const { state } = view;
    if (view.compositionStarted || isInlineDiffActive(state)) return false;
    const active = view.dom.ownerDocument.activeElement?.closest<HTMLElement>('.cm-live-block-code');
    const preview = active && view.dom.contains(active) ? blockMounts.get(active)?.preview : undefined;
    let range: SourceRange | null;
    if (preview?.kind === 'code') {
      if (state.sliceDoc(preview.from, preview.to) !== preview.source) return false;
      range = codeSourceRange(state, preview);
    } else {
      const { main, ranges } = state.selection;
      if (ranges.length !== 1) return false;
      range = fencedCodeSourceAt(state, main.from);
      if (!range || main.from < range.from || main.to > range.to || (main.from === range.from && main.to === range.to)) return false;
    }
    view.dispatch({
      selection: { anchor: range.from, head: range.to },
      userEvent: 'select',
      effects: preview ? setMarkdownLiveSource.of({ from: preview.from, to: preview.to, kind: preview.kind }) : [],
    });
    if (preview) view.focus();
    return true;
  },
}]));

function isStandalone(state: EditorState, from: number, to: number): boolean {
  const start = state.doc.lineAt(from);
  const end = state.doc.lineAt(to);
  return !state.doc.sliceString(start.from, from).trim() && !state.doc.sliceString(to, end.to).trim();
}

function collectDecorations(state: EditorState, window: SourceRange, filePath: string, headerEnd: number): DecorationSet {
  if (isInlineDiffActive(state)) return Decoration.none;
  const ranges: Array<Range<Decoration>> = [];
  const tree = syntaxTree(state);
  // Rendered containers (not the one being source-edited) own their
  // interior; Image/FencedCode/math widgets must stay out of their range or
  // replace decorations overlap.
  const activeContainers = activeContainerBlocks(state, currentMarkdownLiveSource(state));
  const inActiveContainer = (from: number, to: number) =>
    activeContainers.some((block) => from < block.to && block.from < to);
  const add = (preview: BlockPreviewRange) => {
    const { from, to, block } = preview;
    if (to <= from || from < headerEnd || to <= window.from || from >= window.to || markdownLiveSourceIntersects(state, from, to)) return;
    if (!block && state.doc.lineAt(from).number !== state.doc.lineAt(to).number) return;
    const source = state.doc.sliceString(from, to);
    const widget = new BlockPreviewWidget({ ...preview, source }, filePath);
    ranges.push(Decoration.replace({ widget, block }).range(from, to));
  };
  for (const container of activeContainers) {
    add({ kind: 'container', from: container.from, to: container.to, block: true, base: container.base });
  }

  tree.iterate({
    from: window.from,
    to: window.to,
    enter(node) {
      if (node.name === 'Table' || node.name === 'CodeBlock') return false;
      if (node.name === 'Image' && node.node.getChild('URL')) {
        const line = state.doc.lineAt(node.from);
        // Hide the image syntax plus any run of trailing width comments
        // (fractional tolerated — a pre-fix bug wrote and accumulated them).
        // Whitespace only joins markers INSIDE the run; the run stops at the
        // first other character, so text after it (another image, a note)
        // stays visible, and readSourceWidth returns the last (most recent)
        // marker of the run as the width.
        let commentEnd: number | null = null;
        if (node.to <= line.to) {
          const run = state.doc.sliceString(node.to, line.to).match(/^(?:\s*<!--\s*width=\d+(?:\.\d+)?\s*-->)+/);
          if (run) commentEnd = node.to + run[0].length;
        }
        const to = commentEnd ?? node.to;
        // 追加六：与 active 容器相交的图片交给容器渲染管线，避免重叠 replace。
        if (inActiveContainer(node.from, to)) return false;
        const width = commentEnd == null ? null : readSourceWidth('img', state.doc.sliceString(node.from, to), 1);
        add({ kind: 'image', from: node.from, to, block: isStandalone(state, node.from, to), width });
        return false;
      }
      if (node.name !== 'FencedCode') return;
      // 追加六：active 容器内的围栏由容器渲染管线出静态阅读代码块。
      if (inActiveContainer(node.from, node.to)) return false;
      const fence = liveFence(state, node.node);
      if (!fence || !isStandalone(state, node.from, node.to)) return false;
      const firstLine = state.doc.lineAt(node.from);
      if (fence.kind === 'mermaid') {
        const diagram = state.doc.sliceString(firstLine.to + 1, fence.closing.from).trim();
        const width = readSourceWidth('fence', firstLine.text, 1);
        if (diagram) add({ kind: 'mermaid', from: node.from, to: node.to, block: true, diagram, width });
      } else {
        const lineCount = fence.closing.number - firstLine.number - 1;
        add({ kind: 'code', from: firstLine.from, to: node.to, block: true, language: fence.language, lineCount });
      }
      return false;
    },
  });

  for (const segment of findMathSegmentsInWindow(state, window.from, window.to)) {
    if (segment.to > tree.length) continue;
    // 追加六：active 容器内的公式由容器渲染管线渲染。
    if (inActiveContainer(segment.from, segment.to)) continue;
    let node = tree.resolveInner(segment.from, 1);
    for (; node.parent; node = node.parent) {
      if (node.name === 'Table' || node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'Image') break;
    }
    if (node.parent) continue;
    add({
      kind: 'math', from: segment.from, to: segment.to,
      block: segment.kind === 'display' && isStandalone(state, segment.from, segment.to),
    });
  }
  return RangeSet.of(ranges, true);
}

const refreshWindow = StateEffect.define<SourceRange>();
const windowMargin = 2000;

export function markdownLiveBlocksExtension(filePath: string): Extension {
  const blocks = StateField.define<{ window: SourceRange; decorations: DecorationSet; headerEnd: number }>({
    create(state) {
      const window = { from: 0, to: Math.min(state.doc.length, windowMargin) };
      const headerEnd = markdownFrontmatterEnd(state.doc);
      return { window, decorations: collectDecorations(state, window, filePath, headerEnd), headerEnd };
    },
    update(value, transaction) {
      const refresh = transaction.effects.find((effect) => effect.is(refreshWindow));
      const diffChanged = isInlineDiffActive(transaction.state) !== isInlineDiffActive(transaction.startState);
      const sourceChanged = !sameMarkdownLiveSource(
        currentMarkdownLiveSource(transaction.startState),
        currentMarkdownLiveSource(transaction.state),
      );
      if (!refresh && !diffChanged && !transaction.docChanged && !sourceChanged && syntaxTree(transaction.startState) === syntaxTree(transaction.state)) return value;
      const window = refresh?.value ?? {
        from: transaction.changes.mapPos(value.window.from, -1),
        to: transaction.changes.mapPos(value.window.to, 1),
      };
      const headerChanged = transaction.docChanged && (value.headerEnd === 0 || transaction.changes.touchesRange(0, value.headerEnd));
      const headerEnd = headerChanged ? markdownFrontmatterEnd(transaction.state.doc) : value.headerEnd;
      return { window, decorations: collectDecorations(transaction.state, window, filePath, headerEnd), headerEnd };
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });

  const followViewport = ViewPlugin.fromClass(class {
    private queued = false;
    private disposed = false;
    constructor(private view: EditorView) { this.schedule(); }
    update() { this.schedule(); }
    destroy() { this.disposed = true; }

    private schedule() {
      const { from, to } = this.view.viewport;
      const current = this.view.state.field(blocks).window;
      if (this.queued || (from >= current.from && to <= current.to)) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (this.disposed || this.view.compositionStarted) return;
        const { viewport, state } = this.view;
        this.view.dispatch({ effects: refreshWindow.of({
          from: Math.max(0, viewport.from - windowMargin),
          to: Math.min(state.doc.length, viewport.to + windowMargin),
        }) });
      });
    }
  });

  return [blocks, followViewport, selectCodeBlock, keepCodeBlockInPlace];
}

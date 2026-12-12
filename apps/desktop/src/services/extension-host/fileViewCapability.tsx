/**
 * File view capability: the Vault editor's editor + preview, handed to an
 * extension as one component.
 *
 * The pieces are the Vault work area's own, not a second implementation:
 * `EditorPane` (the CodeMirror editor, live markdown mode, the right-middle
 * tool rail), `PreviewPane` (the file type's preview, reading zoom, markmap)
 * and `OutlineSidebar` (the outline the rail's first button opens). They are
 * wired to the extension's document instead of a file tab, so keybindings,
 * highlighting, the user's editor preferences, the tool rail and the
 * preview's pinch / ⌘± zoom all behave as they do in the Vault.
 *
 * The edit / live / split / preview switch is NOT drawn here either: this
 * publishes the modes it supports to {@link useExtensionFileViewStore} so the
 * top bar's single mode segment drives it, exactly as it drives the Vault
 * editor.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import type {
  ExtensionFileViewCapability,
  ExtensionFileViewProps,
  ExtensionManifest,
  ViewMode,
} from '@folyn/extension-host';
import type { PreviewProps } from '@/components/file-types/types';
import type { FolynEditorHandle } from '@/editor/EditorView';
import type { FileTab } from '@/store/editorStore';
import { EditorView } from '@codemirror/view';
import { detectFileType } from '@/store/editorStore';
import { getHandlerById, getMode, getModeComponent, getSupportedModes } from '@/components/file-types/registry';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { useEditorPrefsStore } from '@/store/editorPrefsStore';
import { useExtensionFileViewStore } from '@/store/extensionFileViewStore';
import { externalFileProvider } from '@/services/externalFileProvider';
import { isExternalPath } from '@/utils/isExternalPath';
import { AssetResolverContext } from '@/components/file-types/markdown/assetResolver';
import { navigateToHeadingLine } from '@/components/file-types/markdown/headingNav';
import { EditorPane } from '@/components/work-area/EditorPane';
import { PreviewPane } from '@/components/work-area/PreviewPane';
import { OutlineSidebar } from '@/components/work-area/OutlineSidebar';

/** Mode order in the top bar. */
const ORDER: ViewMode[] = ['edit', 'live', 'split', 'preview'];

/** Below this split-area width the outline folds itself away (the Vault's
 *  1040px reading rule; this view has no split markdown, so one value). */
const OUTLINE_MIN_AREA = 1040;

function Notice({ text }: { text: string }) {
  return <div className="prev-body flex-1 overflow-auto pt-2 px-8" style={{ color: 'var(--t3)', fontSize: 13 }}>{text}</div>;
}

function ExtensionFileView({ path, content = '', onChange, onSave, resolveAsset, listDir }: ExtensionFileViewProps) {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  const fileType = useMemo(() => detectFileType(path), [path]);
  const handler = getHandlerById(fileType);
  const isMarkdown = fileType === 'markdown';
  const Preview = useMemo(() => (
    fileType === 'unsupported' ? undefined : getModeComponent(handler, 'preview') as unknown as ComponentType<PreviewProps> | undefined
  ), [fileType, handler]);

  // Only modes this view can actually render, and only those the handler
  // declares: a shell-editor on the left, the type's preview on the right.
  const modes = useMemo<ViewMode[]>(() => {
    const declared = getSupportedModes(handler);
    const shell = (id: ViewMode) => getMode(handler, id)?.kind === 'shell-editor';
    return ORDER.filter(mode => {
      if (!declared.includes(mode)) return false;
      if (mode === 'edit' || mode === 'live') return shell(mode);
      if (mode === 'split') return !!Preview && shell('edit');
      return !!Preview;
    });
  }, [handler, Preview]);
  const modesKey = modes.join(',');
  const hasEditor = modes.includes('edit') || modes.includes('live');

  const mode = useExtensionFileViewStore((s) => s.mode);
  const setMode = useExtensionFileViewStore((s) => s.setMode);
  const markmapMode = useEditorViewStateStore((s) => s.markmapMode);
  const setMarkmapMode = useEditorViewStateStore((s) => s.setMarkmapMode);
  const showLineNumbers = useEditorPrefsStore((s) => s.showLineNumbers);
  const tabSize = useEditorPrefsStore((s) => s.tabSize);
  const wrapColumn = useEditorPrefsStore((s) => s.wrapColumn);
  const editorFont = useEditorPrefsStore((s) => s.editorFont);
  const editorFontSize = useEditorPrefsStore((s) => s.editorFontSize);

  const [text, setText] = useState(content);
  // Split ratio, dragged by the divider — the Vault's own 20/80…80/20 clamp.
  const [editorFlex, setEditorFlex] = useState(1);
  const [previewFlex, setPreviewFlex] = useState(1);
  const splitDragging = useRef(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLDivElement>(null);
  const previewBodyRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<FolynEditorHandle>(null);

  // A handler that renders from text (SVG, markdown, CSV…) needs the file's
  // contents. When the page passes only a local path — a saved download —
  // read it here, the way the Vault editor reads a file before its preview.
  const needsText = !!handler?.needsFileContent && !content && isExternalPath(path);
  const [reading, setReading] = useState(needsText);
  useEffect(() => {
    if (!needsText) return;
    let cancelled = false;
    setReading(true);
    externalFileProvider.readFile(path)
      .then((value) => { if (!cancelled) setText(value); })
      .catch(() => { /* left empty: the notice below explains */ })
      .finally(() => { if (!cancelled) setReading(false); });
    return () => { cancelled = true; };
  }, [needsText, path]);

  // Publish this view's modes, and land on one it actually offers.
  useEffect(() => {
    const store = useExtensionFileViewStore.getState();
    const next = modes.includes(store.mode) ? store.mode : (hasEditor ? 'edit' : 'preview');
    useExtensionFileViewStore.setState({ modes, mode: next });
    // `modesKey` is the stable identity of the array above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modesKey, hasEditor]);
  useEffect(() => () => { useExtensionFileViewStore.setState({ modes: [] }); }, []);

  const handleChange = useCallback((next: string) => {
    setText(next);
    onChange?.(next);
  }, [onChange]);

  // Publish what is on screen, live, for 演示模式 and the top bar's mode
  // segment (which picks the markdown glyph set from the document's type).
  useEffect(() => {
    useExtensionFileViewStore.setState({ current: { path, content: text, resolveAsset } });
  }, [path, text, resolveAsset]);
  useEffect(() => () => { useExtensionFileViewStore.setState({ current: null }); }, []);

  // Markmap is a reading-view state: leaving reading drops it, as in the
  // Vault (otherwise live mode would show nothing and the flag would linger).
  useEffect(() => {
    if (mode !== 'preview' && markmapMode) setMarkmapMode(false);
  }, [mode, markmapMode, setMarkmapMode]);

  // Live mode's mind-map button: flag FIRST, then the mode switch — the
  // effect above only clears markmap for modes that cannot show it.
  const enterMarkmap = useCallback(() => {
    setMarkmapMode(true);
    setMode('preview');
  }, [setMarkmapMode, setMode]);

  const scrollEditorToLine = useCallback((line: number) => {
    const view = editorRef.current?.getView();
    if (!view) return;
    const doc = view.state.doc;
    if (line < 1 || line > doc.lines) return;
    const from = doc.line(line).from;
    view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'start' }) });
  }, []);

  // Outline click: in live mode move the editor to the heading; in reading
  // mode reveal it in the preview (headingNav opens far-windowed chunks).
  const handleOutlineHeadingClick = useCallback((line: number) => {
    if (mode === 'live') return scrollEditorToLine(line);
    const container = previewBodyRef.current;
    if (container) navigateToHeadingLine(container, line);
  }, [mode, scrollEditorToLine]);

  // Split resize: drag the divider, clamped the Vault's way. Measured from the
  // outline's right edge so the outline never counts as editor width.
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!splitDragging.current || !rowRef.current) return;
      const rect = rowRef.current.getBoundingClientRect();
      const left = outlineRef.current?.getBoundingClientRect().right ?? rect.left;
      const width = rect.right - left;
      if (width <= 0) return;
      const clamped = Math.max(0.2, Math.min(0.8, (e.clientX - left) / width));
      setEditorFlex(clamped);
      setPreviewFlex(1 - clamped);
    };
    const handleMouseUp = () => {
      if (!splitDragging.current) return;
      splitDragging.current = false;
      document.body.style.cursor = '';
      document.documentElement.classList.remove('is-resizing');
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  if (reading) return null;
  if (fileType === 'unsupported' || (!Preview && !text)) {
    return <Notice text={`Folyn 没有可显示 .${ext || '?'} 文件的视图。`}/>;
  }

  const markdownLive = isMarkdown && mode === 'live';
  const showEditor = mode !== 'preview' && !!text && hasEditor;
  const showPreview = mode !== 'edit' && mode !== 'live' && !!Preview;
  const showSplit = showEditor && showPreview;
  const showOutline = isMarkdown && (markdownLive || (mode === 'preview' && !!Preview));

  // The Vault editor tabs are host-owned; this synthetic one carries the
  // extension's document through the same panes (id is namespaced so scroll
  // state never collides with a real tab's).
  const tab = useMemo<FileTab>(() => ({
    id: `ext:${path}`,
    name: path.slice(path.lastIndexOf('/') + 1),
    path,
    content: text,
    isDirty: false,
    fileType,
    activity: 'files',
    viewMode: mode,
  }), [path, text, fileType, mode]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden min-w-0">
      <div className="flex-1 flex overflow-hidden min-h-0" ref={rowRef}>
        {/* The outline shares the row with both panes, so opening it shrinks
            the reading column — the Vault's split-container placement. */}
        {showOutline && (
          <OutlineSidebar
            panelRef={outlineRef}
            content={text}
            previewBodyRef={previewBodyRef}
            getEditorView={markdownLive ? () => editorRef.current?.getView() ?? null : undefined}
            onHeadingClick={handleOutlineHeadingClick}
            minAreaWidth={OUTLINE_MIN_AREA}
          />
        )}
        {showEditor && (
          <EditorPane
            ref={editorRef}
            activeTab={tab}
            onContentChange={(_id, next) => handleChange(next)}
            onSave={() => onSave?.(text)}
            markdownLive={markdownLive}
            externalContentVersion={0}
            showLineNumbers={showLineNumbers}
            tabSize={tabSize}
            wrapColumn={wrapColumn}
            editorFont={editorFont}
            editorFontSize={editorFontSize}
            onEnterMarkmap={enterMarkmap}
            pathSource={listDir}
            style={showSplit ? { flexGrow: editorFlex, flexBasis: 0 } : undefined}
          />
        )}
        {showSplit && (
          // The editor's border draws the line; the drag target overlaps
          // both panes and lights that same pixel on hover.
          <div
            className="shrink-0 w-[6px] cursor-col-resize -mx-[3px] group relative z-10"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整预览宽度"
            onMouseDown={() => {
              splitDragging.current = true;
              document.body.style.cursor = 'col-resize';
              document.documentElement.classList.add('is-resizing');
            }}
          >
            <div className="absolute inset-y-0 left-[2px] w-px bg-transparent transition-[background] duration-[140ms] group-hover:bg-acc group-hover:opacity-30" />
          </div>
        )}
        {showPreview && Preview && (
          // PreviewPane owns the reading zoom (pinch / ⌘±), the markmap view,
          // the outline toggle and the tool rail — wrapped so the document's
          // remote images resolve through the extension's `resolveAsset`.
          <AssetResolverContext.Provider value={resolveAsset ?? null}>
            <PreviewPane
              ref={previewBodyRef}
              activeTab={tab}
              Preview={Preview}
              vaultRoot=""
              viewMode={mode}
              previewFlex={previewFlex}
              onChange={handleChange}
              onHeadingClick={showSplit ? scrollEditorToLine : undefined}
            />
          </AssetResolverContext.Provider>
        )}
      </div>
    </div>
  );
}

export function buildExtensionFileView(_manifest: ExtensionManifest): ExtensionFileViewCapability {
  return {
    component: () => ExtensionFileView,
    // Same guard as the Vault's togglePresentationMode: markdown only.
    present({ path, content, resolveAsset }) {
      if (detectFileType(path) !== 'markdown') return;
      useExtensionFileViewStore.getState().setPresenting({ path, content, resolveAsset });
    },
  };
}

import { useRef, useState, useCallback, useEffect, useImperativeHandle, forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useVaultStore } from '@/store/vaultStore';
import { FolynEditor, type FolynEditorHandle } from '@/editor/EditorView';
import type { PathSource } from '@/editor/extensions/pathCompletion';
import { SlashMenu, type SlashMenuItem } from '../editor/SlashMenu';
import { CodeBlockLangMenu } from '../editor/CodeBlockLangMenu';
import { ImagePasteDialog, type ImageSaveConfig } from '../editor/ImagePasteDialog';
import { type SlashMenuState } from '@/editor/extensions/SlashCommandExtension';
import { type CodeBlockMenuState } from '@/editor/extensions/CodeBlockExtension';
import { getStrategy, fileToBase64, convertImageFormat } from '@/utils/imageUploader';
import type { FileTab } from '@/store/editorStore';
import { useEditorStore } from '@/store/editorStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { DiffReviewBar } from './DiffReviewBar';
import { getHandlerById } from '../file-types/registry';
import { MARKDOWN_TOOL_RAIL_CLASS, MarkmapRailButton, OutlineRailButton, PresentationRailButton } from './markdownToolRail';
import { usePresentationPetHide } from './usePresentationPetHide';

interface EditorPaneProps {
  activeTab: FileTab | undefined;
  onContentChange: (tabId: string, content: string) => void;
  onSave: (tabId: string) => void;
  externalContentVersion: number;
  showLineNumbers: boolean;
  tabSize: number;
  wrapColumn: number;
  editorFont: string;
  editorFontSize: number;
  style?: React.CSSProperties;
  markdownLive?: boolean;
  active?: boolean;
  /** ponytail: read-only mode for the version-history snapshot view. Passes
   *  through to FolynEditor's `EditorState.readOnly.of(true)`. */
  readOnly?: boolean;
  /** ⌘F match highlighting in the editor (FindBar mirror): null/undefined
   *  clears. Passes through to FolynEditor's findMarks decorations. */
  findMarks?: Array<{ line: number; colStart: number; colEnd: number; current: boolean }> | null;
  /** PRD §13.2 — live fullscreen presentation: the mounted editor pane
   *  itself goes fullscreen (fixed inset-0, same layer as the read-only
   *  PresentationOverlay deck) and stays editable. Styling + chrome only —
   *  the editor is NOT remounted (cursor, scroll, undo history intact). */
  fullscreen?: boolean;
  /** Live-mode rail: what the mind-map button does. The Vault's behaviour is
   *  the default (markmap on, then the shared view mode switches to reading).
   *  An extension-hosted file view passes its OWN mode switch, so the click
   *  never changes the Vault editor behind the page. */
  onEnterMarkmap?: () => void;
  /** Lists folders for a document that is not on disk, so `![](…)` path
   *  completion suggests where it really lives (extension-hosted documents). */
  pathSource?: PathSource;
}

export const EditorPane = forwardRef<FolynEditorHandle, EditorPaneProps>(
  function EditorPane(
    {
      activeTab,
      onContentChange,
      onSave,
      externalContentVersion,
      showLineNumbers,
      tabSize,
      wrapColumn,
      editorFont,
      editorFontSize,
      style,
      markdownLive,
      active = true,
      readOnly,
      findMarks,
      fullscreen,
      onEnterMarkmap,
      pathSource,
    },
    ref,
  ) {
    const editorRef = useRef<FolynEditorHandle>(null);
    const { t } = useTranslation();

    // Expose FolynEditorHandle to parent via forwarded ref
    useImperativeHandle(ref, () => ({
      getView: () => editorRef.current?.getView() ?? null,
      getScrollDOM: () => editorRef.current?.getScrollDOM() ?? null,
      commitPendingEdit: () => editorRef.current?.commitPendingEdit?.() ?? true,
      replaceContent: (content: string) => {
        editorRef.current?.replaceContent(content);
      },
    }));

    // Slash menu state
    const [slashMenu, setSlashMenu] = useState<SlashMenuState>({ visible: false, pos: 0, filter: '' });
    const [slashMenuPosition, setSlashMenuPosition] = useState({ top: 0, left: 0 });
    // Escape closes the menu even though the "/filter" text stays in the doc;
    // the menu stays closed only while the trigger position is unchanged.
    // Typing more or moving the cursor clears the dismissal (mirrors the
    // rich-text editor's dismissedFromRef pattern).
    const dismissedSlashPosRef = useRef<number | null>(null);

    // Code block language menu state
    const [codeBlockMenu, setCodeBlockMenu] = useState<CodeBlockMenuState>({ visible: false, triggerPos: 0, blockStart: 0, filter: '', selectedIndex: 0 });
    const [codeBlockMenuPosition, setCodeBlockMenuPosition] = useState({ top: 0, left: 0 });

    // Image paste dialog state
    const [imagePasteVisible, setImagePasteVisible] = useState(false);
    const [imagePasteFile, setImagePasteFile] = useState<File | null>(null);
    const [imagePastePreviewUrl, setImagePastePreviewUrl] = useState('');
    const vaultRoot = useVaultStore((s) => s.currentVault?.basePath ?? '');

    // Sync external content changes (e.g. AI accept) to the CodeMirror editor
    useEffect(() => {
      if (externalContentVersion === 0) return;
      if (!activeTab || !editorRef.current) return;
      editorRef.current.replaceContent(activeTab.content);
    }, [externalContentVersion]);

    const getView = useCallback(() => editorRef.current?.getView() ?? null, []);

    const handleCodeBlockMenuChange = useCallback((state: CodeBlockMenuState) => {
      setCodeBlockMenu(state);
      if (state.visible) {
        requestAnimationFrame(() => {
          const view = getView();
          if (!view) return;
          try {
            const pos = view.state.selection.main.head;
            const safePos = Math.min(pos, view.state.doc.length);
            const coords = view.coordsAtPos(safePos);
            if (coords) {
              setCodeBlockMenuPosition({ top: coords.bottom + 4, left: coords.left });
            }
          } catch {}
        });
      }
    }, [getView]);

    const handleSlashMenuChange = useCallback((state: SlashMenuState) => {
      // Re-arm the menu once the trigger moves (user typed more or moved the
      // cursor); a dismissed menu stays closed only at the same position.
      if (dismissedSlashPosRef.current !== null && state.pos !== dismissedSlashPosRef.current) {
        dismissedSlashPosRef.current = null;
      }
      const effective = dismissedSlashPosRef.current !== null && state.pos === dismissedSlashPosRef.current
        ? { ...state, visible: false }
        : state;
      setSlashMenu(effective);
      if (effective.visible) {
        const view = getView();
        if (view) {
          const coords = view.coordsAtPos(effective.pos);
          if (coords) {
            setSlashMenuPosition({ top: coords.bottom + 4, left: coords.left });
          }
        }
      }
    }, [getView]);

    const handleSlashSelect = useCallback((item: SlashMenuItem) => {
      const view = getView();
      if (!view) return;

      const menuState = slashMenu;
      const line = view.state.doc.lineAt(menuState.pos);
      const slashStart = line.from;

      // Cursor landing spot, explicit first: basic blocks carry `cursorOffset`
      // (code block / table land INSIDE the template). Otherwise the legacy
      // heuristics for container templates: an empty "" (e.g. file-preview's
      // src="") drops the cursor between the quotes; default is the end.
      // Ceiling: no other extension template uses empty quotes today; if one
      // starts, the heuristic would jump to the first "" — revisit if/when it
      // bites.
      const emptyQuoteIdx = item.template.indexOf('""');
      const anchorOffset =
        item.cursorOffset ?? (emptyQuoteIdx >= 0 ? emptyQuoteIdx + 1 : item.template.length);

      dismissedSlashPosRef.current = null;
      view.dispatch({
        changes: { from: slashStart, to: menuState.pos, insert: item.template },
        selection: { anchor: slashStart + anchorOffset },
      });
      view.focus();
    }, [getView, slashMenu]);

    const handleSlashClose = useCallback(() => {
      dismissedSlashPosRef.current = slashMenu.pos;
    }, [slashMenu]);

    const handleImageConfirm = useCallback(async (config: ImageSaveConfig) => {
      if (!imagePasteFile) return;
      try {
        const strategy = getStrategy(config.target);
        const originalFormat = imagePasteFile.type.split('/')[1] as string;
        const needsConversion = config.format !== originalFormat;
        const base64 = needsConversion
          ? await convertImageFormat(imagePasteFile, config.format)
          : await fileToBase64(imagePasteFile);
        const result = await strategy.upload(base64, config, vaultRoot, activeTab?.path);
        const view = editorRef.current?.getView();
        if (view) {
          const pos = view.state.selection.main.head;
          const hasCustomSize = config.width || config.height;
          // ponytail: per-segment encodeURIComponent is for local paths
          // whose segments may contain spaces / special chars. Applying it
          // to an `https://` URL splits on `/` and runs encodeURIComponent
          // on `https:` → `https%3A` (because `:` is not in encodeURIComponent's
          // always-allowed set), breaking the protocol. Skip the encode pass
          // for URLs that are already valid (http(s) / data / asset) — only
          // local relative paths (`./foo/bar baz.png`) need it.
          const raw = result.markdownUrl;
          const encodedUrl = /^(?:https?:|data:|asset:)/i.test(raw)
            ? raw
            : raw.split('/').map(encodeURIComponent).join('/');
          const imageMarkdown = hasCustomSize
            ? `<img src="${encodedUrl}" alt="${config.fileName}"${config.width ? ` width="${config.width}"` : ''}${config.height ? ` height="${config.height}"` : ''} />`
            : `![${config.fileName}](${encodedUrl})`;
          view.dispatch({
            changes: { from: pos, to: pos, insert: imageMarkdown },
            selection: { anchor: pos + imageMarkdown.length },
          });
          view.focus();
        }
      } catch (error) {
        console.error('[ImageUpload] Failed:', error);
      } finally {
        URL.revokeObjectURL(imagePastePreviewUrl);
        setImagePasteVisible(false);
        setImagePasteFile(null);
        setImagePastePreviewUrl('');
      }
    }, [imagePasteFile, imagePastePreviewUrl, vaultRoot, activeTab?.path]);

    const handleImageCancel = useCallback(() => {
      URL.revokeObjectURL(imagePastePreviewUrl);
      setImagePasteVisible(false);
      setImagePasteFile(null);
      setImagePastePreviewUrl('');
    }, [imagePastePreviewUrl]);

    const EditorAccessory = activeTab ? getHandlerById(activeTab.fileType)?.editorAccessory : undefined;

    // Right-middle floating rail in live mode (PRD §12): the SAME rail the
    // reading pane shows (shared markdownToolRail buttons). `group/live` on
    // the pane root scopes the buttons' hover-clarify to this pane, exactly
    // like `group/prev` on the reading pane. Outline/presentation behave
    // identically; markmap in live = "enter mindmap": flip to reading mode
    // (through editorStore.setViewMode — commits any pending live table-cell
    // edit + persists the per-tab mode) with markmap on. Flag FIRST, mode
    // second: WorkArea's clear effect resets markmap only when the shown
    // mode is not `preview`, so the enter path must not trip it.
    const markmapMode = useEditorViewStateStore((s) => s.markmapMode);
    const enterMarkmap = useCallback(() => {
      useEditorViewStateStore.getState().setMarkmapMode(true);
      useEditorStore.getState().setViewMode('preview');
    }, []);
    // An extension-hosted pane owns the mode switch it is showing; the
    // default (the Vault editor's) would flip the editor behind the page.
    const enterMarkmapHere = onEnterMarkmap ?? enterMarkmap;

    // ── Live fullscreen chrome (PRD §13.2) ──────────────────────────────
    // Esc exits, mirroring PresentationOverlay's mechanism (window CAPTURE
    // phase — it must beat the editor's keymaps, which listen on the content
    // DOM in bubble phase). Guards: overlays and in-flight table drafts own
    // the Esc key first — a live table-cell draft input cancels the draft
    // (its own keydown handler runs after ours and stops propagation), a
    // visible table-conflict notice / recovery panel keeps the keyboard, and
    // the code-focus view + image lightbox close themselves. The conflict
    // selector needs `:not([hidden])`: every live table widget carries a
    // hidden `.cm-live-table-conflict` notice node, so a bare class match
    // would refuse Esc forever.
    const [hintVisible, setHintVisible] = useState(true);
    useEffect(() => {
      if (!fullscreen) return;
      setHintVisible(true);
      const timer = setTimeout(() => setHintVisible(false), 3000);
      return () => clearTimeout(timer);
    }, [fullscreen]);

    useEffect(() => {
      if (!fullscreen) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        // IME owns the keyboard while composing (CJK Esc cancels the
        // composition, not the fullscreen — same convention as FindBar /
        // SlashMenu; some WebKit versions report keyCode 229 with
        // isComposing already false).
        if (e.isComposing || e.keyCode === 229) return;
        if (document.querySelector('.md-code-focus-overlay, .image-lightbox, .cm-live-table-draft-input, .cm-live-table-conflict:not([hidden])')) return;
        e.preventDefault();
        e.stopPropagation();
        useEditorViewStateStore.getState().setPresentationMode(false);
      };
      // Capture phase: same reason as PresentationOverlay — the exit must
      // beat the editor's own Esc handling on the visible surface.
      window.addEventListener('keydown', onKey, true);
      return () => window.removeEventListener('keydown', onKey, true);
    }, [fullscreen]);

    // Same pet window handling as the read-only deck (shared hook) — ONLY
    // while this pane is the fullscreen surface: the pane mounts for every
    // editor tab, and an ungated hide would dismiss the pet during ordinary
    // editing.
    usePresentationPetHide(!!fullscreen);

    return (
      <div
        className={`group/live flex-1 overflow-hidden min-w-[200px] ${active ? 'flex flex-col' : 'hidden'} ${markdownLive ? '' : 'border-r border-brd'} ${fullscreen ? 'fixed inset-0 z-[200] bg-bg' : ''}`}
        style={style}
      >
        <DiffReviewBar editorRef={editorRef} activeTab={activeTab} />
        <div className="flex-1 overflow-hidden flex flex-col min-h-0 relative doc-surface">
          <FolynEditor
            key={`${showLineNumbers}-${tabSize}-${wrapColumn}-${editorFont}-${editorFontSize}`}
            ref={editorRef}
            tabId={activeTab?.id}
            filePath={activeTab?.path ?? ''}
            initialContent={activeTab?.content ?? ''}
            initialCursorLine={activeTab?.cursorLine}
            initialCursorCol={activeTab?.cursorCol}
            initialScrollTop={activeTab?.editorScrollTop}
            onChange={(content) => {
              if (activeTab) onContentChange(activeTab.id, content);
            }}
            onSave={() => {
              if (activeTab) onSave(activeTab.id);
            }}
            onSlashMenuChange={handleSlashMenuChange}
            onCodeBlockMenuChange={handleCodeBlockMenuChange}
            onImagePaste={(file, previewUrl) => {
              setImagePasteFile(file);
              setImagePastePreviewUrl(previewUrl);
              setImagePasteVisible(true);
            }}
            readOnly={readOnly}
            markdownLive={markdownLive}
            active={active}
            findMarks={findMarks}
            pathSource={pathSource}
          />
          {markdownLive && active && activeTab?.fileType === 'markdown' && (
            <div className={MARKDOWN_TOOL_RAIL_CLASS}>
              {/* Fullscreen keeps ONLY the presentation button (its click
                  exits); the outline sidebar is covered by the fullscreen
                  layer and markmap would switch the mode — both pointless
                  here (PRD §13.2). */}
              {!fullscreen && <MarkmapRailButton group="live" active={markmapMode} onClick={enterMarkmapHere} />}
              {!fullscreen && <OutlineRailButton group="live" />}
              <PresentationRailButton group="live" />
            </div>
          )}
          {/* Top-center exit hint — the same 3s-fading shape as the deck's
              (kept mounted so it fades instead of popping). */}
          {fullscreen && (
            <div
              className="absolute top-6 left-1/2 -translate-x-1/2 px-4 py-2 rounded-[8px] bg-panel border border-brd text-t2 text-[13px] shadow-[0_2px_12px_rgba(0,0,0,0.15)] select-none pointer-events-none transition-opacity duration-500"
              style={{ opacity: hintVisible ? 1 : 0 }}
            >
              {t('editor:presentation.exitHintLive')}
            </div>
          )}
          <SlashMenu
            visible={active && slashMenu.visible}
            filter={slashMenu.filter}
            position={slashMenuPosition}
            onSelect={handleSlashSelect}
            onClose={handleSlashClose}
          />
          <CodeBlockLangMenu
            visible={active && codeBlockMenu.visible}
            menuState={codeBlockMenu}
            position={codeBlockMenuPosition}
            getView={getView}
          />
          <ImagePasteDialog
            visible={active && imagePasteVisible}
            previewUrl={imagePastePreviewUrl}
            currentFilePath={activeTab?.path ?? ''}
            vaultRoot={vaultRoot}
            onConfirm={handleImageConfirm}
            onCancel={handleImageCancel}
          />
          {/* The file type's own overlay on the editor (e.g. dbml's persisted-
              style status button). It places itself inside this pane. */}
          {activeTab && EditorAccessory && (
            <EditorAccessory content={activeTab.content ?? ''} filePath={activeTab.path} />
          )}
        </div>
      </div>
    );
  },
);

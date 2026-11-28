import { useEffect, useRef, useState } from 'react';
import { useEditor, EditorContent, type JSONContent } from '@tiptap/react';
import { useTranslation } from 'react-i18next';
import { moveTableRow, moveTableColumn, CellSelection, selectedRect } from '@tiptap/pm/tables';
import {
  TableCellsMerge,
  TableCellsSplit,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Trash2,
  Paintbrush,
  Eraser,
} from 'lucide-react';
import type { EditorProps } from 'folyn-extension-sdk';
import {
  deserializeToContent,
  emptyDoc,
  serializeToDisk,
  shouldApplyExternalContent,
} from './richTextContent';
import { RichTextToolbar } from './RichTextToolbar';
import { getRichTextExtensions, type MathEditHandler, type MathEditKind, type ImagePasteHandler } from './richTextExtensions';
import {
  computeSlashState,
  INITIAL_SLASH_STATE,
  writeSlashState,
  type SlashCommandState,
} from './RichTextSlashExtension';
import { RichTextSlashMenu } from './RichTextSlashMenu';
import { RichTextMathModal } from './RichTextMathModal';
import { TableControlsOverlay, domCellToPos } from './TableControlsOverlay';
import { TableMenu, type TableMenuItem } from './TableMenu';
import { ImagePasteDialog, type ImageSaveConfig } from './dialogs/ImagePasteDialog';
import { TableConvertDialog, type TableConvertChoice } from './dialogs/TableConvertDialog';
import { MarkdownConvertDialog, type MarkdownConvertChoice } from './dialogs/MarkdownConvertDialog';
import { dispatchTableNode, type TablePasteHandler } from './markdownTablePaste';
import { insertMarkdownBlocks, insertRawMarkdownText, type MarkdownPasteHandler } from './markdownPaste';
import {
  getStrategy,
  fileToBase64,
  convertImageFormat,
} from './utils/imageUploader';
import { getApi } from './api';
import { VaultRootContext } from './vaultRootContext';
// ponytail: KaTeX CSS is bundled by the host (apps/desktop/src/main.tsx) into
// the global stylesheet. The extension renders host-realm, so the host CSS
// covers .katex layout. The standalone HTML export inlines the same rules via
// exporters/richtextHtml.ts (esbuild .css:'text' loader).

// ponytail: anti-write-back-loop guard — drawio loadedXml + loadedXmlRef
// pattern, adapted for tiptap (no iframe). User edits update the ref ONLY
// (no setLoadedContent) and debounce onChange; external content changes
// (AI apply via setContentExternal → remount; AI reject via revertEditorTab
// → updateTabContent WITHOUT a version bump → in-place setContent) call
// editor.commands.setContent(parsed, { emitUpdate: false }) so onUpdate
// does not fire and the loop is broken. The pending debounce timer is
// cleared before setContent so a stale user save can't clobber the just-
// applied external content (race guard).
//
// Why not mount-only + remount like the drawio editor in this repo: a
// remount destroys tiptap cursor + undo history on every external change.
// The in-place setContent preserves the editor instance; revertEditorTab
// (reject path) deliberately routes through updateTabContent (no version
// bump) so this effect fires. The accept path bumps externalContentVersion
// and remounts — also fine, the effect is a no-op on a fresh mount (ref
// initialized from content).

export function RichTextEditor({ content, onChange, filePath, vaultRoot = '' }: EditorProps) {
  const { t } = useTranslation();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // null = closed; otherwise the modal's initial kind/pos/latex. pos is null
  // for insert-at-cursor, the node position for editing an existing node.
  const [mathModal, setMathModal] = useState<{
    kind: MathEditKind;
    pos: number | null;
    latex: string;
  } | null>(null);
  // ponytail: math node click → open the LaTeX editor modal. Mathematics'
  // onClick is captured at extension-creation time (first render), so it
  // routes through this ref to always reach the latest handler (same
  // "latest value" pattern as onChangeRef above).
  const mathEditRef = useRef<MathEditHandler>(() => {});
  mathEditRef.current = (node, pos, kind) =>
    setMathModal({ kind, pos, latex: String(node.attrs.latex ?? '') });
  // Tracks the last content we handed to the editor (mount init or a
  // setContent call) OR the last JSON the user's edit emitted. Either way,
  // it's what the content prop should equal when the change originated from
  // us — so the content-prop effect sees them equal and skips the reload.
  const loadedContentRef = useRef(content);

  // ponytail: image paste/drop dialog state. The RichTextImage extension's
  // ProseMirror extension calls onImagePaste with the pasted files + insert
  // position; we open the same ImagePasteDialog the markdown editor uses so
  // target/format/size selection is consistent across file types. Confirm
  // reuses imageUploader strategies (LocalFileStrategy → vault-relative
  // `./<dir>/<name>.<fmt>`), and resolveVaultRelativePath strips the `./`
  // at render so the NodeView loads via convertFileSrc — same mechanism
  // MarkdownPreview uses for `![](pic.png)`.
  const [imagePasteVisible, setImagePasteVisible] = useState(false);
  const [imagePasteFile, setImagePasteFile] = useState<File | null>(null);
  const [imagePastePreviewUrl, setImagePastePreviewUrl] = useState('');
  const [imagePastePos, setImagePastePos] = useState(0);
  // ponytail: vaultRoot is projected by WorkArea (EditorProps.vaultRoot). Phase 1
  // added it to EditorProps; the shell threads it from useVaultStore so the
  // extension never touches the host store directly.
  // ponytail: dialog UI is single-image; multi-file paste keeps only the
  // first. Ceiling noted; add a queue loop if batch upload becomes common.
  const onImagePasteRef = useRef<ImagePasteHandler>(() => {});
  onImagePasteRef.current = (files, pos) => {
    const f = files[0];
    if (!f) return;
    setImagePasteFile(f);
    setImagePastePos(pos);
    setImagePastePreviewUrl(URL.createObjectURL(f));
    setImagePasteVisible(true);
  };

  // ponytail: smart paste → table convert dialog (rich-text path). When the
  // MarkdownTablePaste extension detects a TSV table on paste, it calls
  // onTablePaste; we honor the saved tablePasteMode ('ask'|'convert'|'text')
  // and, when 'ask', open the TableConvertDialog. On resolve we dispatch the
  // native table node or replay the raw text. Markdown-source tables convert
  // directly in the extension (no prompt), mirroring the .md editor rule.
  // ponytail: SDK storage is async (per-extension namespaced); the host's
  // sync Zustand store is replaced with a local-state mirror loaded in a
  // useEffect. Default 'ask' so the dialog shows on first paste before the
  // async load resolves (no flash of wrong behavior — 'ask' is the safe
  // middle choice).
  const [tablePasteMode, setTablePasteMode] = useState<'ask' | 'convert' | 'text'>('ask');
  useEffect(() => {
    let cancelled = false;
    getApi().storage.get('tablePasteMode').then((v) => {
      if (cancelled) return;
      if (v === 'convert' || v === 'text' || v === 'ask') setTablePasteMode(v);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const persistTablePasteMode = useRef<(v: 'ask' | 'convert' | 'text') => void>(() => {});
  persistTablePasteMode.current = (v) => {
    setTablePasteMode(v);
    void getApi().storage.set('tablePasteMode', v).catch(() => {});
  };
  const tablePasteModeRef = useRef(tablePasteMode);
  tablePasteModeRef.current = tablePasteMode;
  const [tableConvert, setTableConvert] = useState<{
    visible: boolean;
    summary: string;
    tableNode: import('@tiptap/react').JSONContent | null;
    rawText: string;
    // The editor instance captured at paste time; useEditor is stable but
    // keep the ref to avoid stale-closure races across rapid pastes.
    editor: ReturnType<typeof useEditor> | null;
  }>({ visible: false, summary: '', tableNode: null, rawText: '', editor: null });
  const onTablePasteRef = useRef<TablePasteHandler>(() => 'text');
  onTablePasteRef.current = (payload) => {
    const mode = tablePasteModeRef.current;
    if (mode === 'convert') {
      // Single dispatch site: the extension owns the dispatch on remembered
      // 'convert'; the host dispatches only on dialog resolve (resolveTableConvert).
      return 'convert';
    }
    if (mode === 'text') {
      return 'text';
    }
    // 'ask' → hold and show the dialog. The extension claims the paste
    // (preventDefault) so we must replay either the table or the raw text.
    setTableConvert({
      visible: true,
      summary: payload.summary,
      tableNode: payload.tableNode,
      rawText: payload.rawText,
      editor,
    });
    return 'ask';
  };

  // ponytail: resolve the table-paste dialog — dispatch the native table or
  // replay the raw clipboard text, and persist the choice when "remember" is
  // checked. The editor instance from useEditor dispatches via .view; we use
  // the captured editor at paste time, falling back to the live one.
  const resolveTableConvert = (choice: TableConvertChoice) => {
    const cap = tableConvert;
    const ed = cap.editor ?? editor;
    if (choice.convert && cap.tableNode && ed) {
      dispatchTableNode(ed.view, cap.tableNode);
    } else if (ed && cap.rawText) {
      // "Paste as text": insert the raw clipboard text as a text node at the
      // current selection (preventDefault was called in the extension).
      ed.chain().focus().insertContent(cap.rawText).run();
    }
    if (choice.remember) {
      persistTablePasteMode.current(choice.convert ? 'convert' : 'text');
    }
    setTableConvert({ visible: false, summary: '', tableNode: null, rawText: '', editor: null });
  };

  // ponytail: smart paste → Markdown source convert dialog (rich-text path).
  // When the MarkdownPaste extension detects markdown-like PLAIN text (no
  // text/html on the clipboard), it calls onMarkdownPaste; we honor the saved
  // markdownPasteMode ('ask'|'convert'|'text' — a SEPARATE key from
  // tablePasteMode so the two smart-paste preferences are remembered
  // independently) and, when 'ask', open the MarkdownConvertDialog. On
  // resolve we insert the converted rich-text blocks (via insertMarkdownBlocks
  // — insertContent handles cursor splitting) or replay the raw markdown
  // text. The extension owns the dispatch for the remembered 'convert' mode
  // (single dispatch site — the table handler follows the same contract
  // since its double-insert fix), so we never dispatch inside
  // onMarkdownPaste itself.
  const [markdownPasteMode, setMarkdownPasteMode] = useState<'ask' | 'convert' | 'text'>('ask');
  useEffect(() => {
    let cancelled = false;
    getApi().storage.get('markdownPasteMode').then((v) => {
      if (cancelled) return;
      if (v === 'convert' || v === 'text' || v === 'ask') setMarkdownPasteMode(v);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const persistMarkdownPasteMode = useRef<(v: 'ask' | 'convert' | 'text') => void>(() => {});
  persistMarkdownPasteMode.current = (v) => {
    setMarkdownPasteMode(v);
    void getApi().storage.set('markdownPasteMode', v).catch(() => {});
  };
  const markdownPasteModeRef = useRef(markdownPasteMode);
  markdownPasteModeRef.current = markdownPasteMode;
  const [markdownConvert, setMarkdownConvert] = useState<{
    visible: boolean;
    preview: string;
    content: JSONContent[] | null;
    rawText: string;
    // The editor instance captured at paste time; useEditor is stable but
    // keep the ref to avoid stale-closure races across rapid pastes.
    editor: ReturnType<typeof useEditor> | null;
  }>({ visible: false, preview: '', content: null, rawText: '', editor: null });
  const onMarkdownPasteRef = useRef<MarkdownPasteHandler>(() => 'text');
  onMarkdownPasteRef.current = (payload) => {
    const mode = markdownPasteModeRef.current;
    if (mode === 'convert') {
      // The extension dispatches on 'convert' — we only report the mode.
      return 'convert';
    }
    if (mode === 'text') {
      return 'text';
    }
    // 'ask' → hold and show the dialog. The extension claims the paste
    // (preventDefault) so we must replay either the converted blocks or the
    // raw markdown text on resolve.
    setMarkdownConvert({
      visible: true,
      preview: payload.preview,
      content: payload.content,
      rawText: payload.rawText,
      editor,
    });
    return 'ask';
  };

  // ponytail: resolve the markdown-paste dialog — insert the converted blocks
  // or replay the raw clipboard markdown, and persist the choice when
  // "remember" is checked. The editor instance from useEditor inserts via
  // insertContent; we use the captured editor at paste time, falling back to
  // the live one.
  const resolveMarkdownConvert = (choice: MarkdownConvertChoice) => {
    const cap = markdownConvert;
    const ed = cap.editor ?? editor;
    if (choice.convert && cap.content && ed) {
      if (!insertMarkdownBlocks(ed, cap.content)) {
        // Schema rejected the converted JSON — fall back to the raw text so
        // the paste never silently loses content (the extension does the
        // same for its remembered-convert path).
        insertRawMarkdownText(ed, cap.rawText);
      }
    } else if (ed && cap.rawText) {
      // "Keep raw": insert the original markdown text as plain text at the
      // current selection (preventDefault was called in the extension).
      // insertRawMarkdownText passes a text-node JSONContent so tiptap's
      // insertText path lands the string VERBATIM — insertContent(<string>)
      // would parse it as HTML and mangle inline tags (`<br>` → hardBreak).
      insertRawMarkdownText(ed, cap.rawText);
    }
    if (choice.remember) {
      persistMarkdownPasteMode.current(choice.convert ? 'convert' : 'text');
    }
    setMarkdownConvert({ visible: false, preview: '', content: null, rawText: '', editor: null });
  };

  const editor = useEditor({
    extensions: getRichTextExtensions({
      onMathEdit: (node, pos, kind) => mathEditRef.current(node, pos, kind),
      onImagePaste: (files, pos) => onImagePasteRef.current(files, pos),
      onTablePaste: (payload) => onTablePasteRef.current(payload),
      onMarkdownPaste: (payload) => onMarkdownPasteRef.current(payload),
    }),
    content: deserializeToContent(content) ?? emptyDoc(),
    onUpdate: ({ editor }) => {
      // User edit: update ref ONLY (not setState), so when our own onChange
      // flows back via updateTabContent → content prop, the effect below
      // sees content === loadedContentRef.current → no reload. Mirror
      // drawio handleAutoSave.
      const json = serializeToDisk(editor.getJSON());
      loadedContentRef.current = json;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        onChangeRef.current(json);
      }, 500);
    },
  });

  const handleImageConfirm = async (config: ImageSaveConfig) => {
    if (!imagePasteFile || !editor) return;
    try {
      const strategy = getStrategy(config.target);
      const originalFormat = imagePasteFile.type.split('/')[1] as string;
      const needsConversion = config.format !== originalFormat;
      const base64 = needsConversion
        ? await convertImageFormat(imagePasteFile, config.format)
        : await fileToBase64(imagePasteFile);
      const result = await strategy.upload(base64, config, vaultRoot, filePath);
      // ponytail: LocalFileStrategy relativizes markdownUrl against the
      // document's directory (markdown's VaultImage uses assetBase=docDir
      // to load it). Rich-text's Image NodeView resolves src against the
      // VAULT root, not the doc dir — so a doc-dir-relative `./<path>`
      // mis-resolves when the .richtext file lives in a vault subdirectory (the
      // file is written at <vault>/notes/assets/x.png but NodeView loads
      // <vault>/assets/x.png → broken-image icon). Compute the vault-
      // relative src directly from the dialog config so NodeView's
      // resolveVaultRelativePath lands on the file the strategy actually
      // wrote. Non-local strategies (OSS/CDN, disabled today) return an
      // http(s) markdownUrl that isLoadableUrlScheme passes through
      // verbatim — fall back to result.markdownUrl for those.
      let src = result.markdownUrl;
      if (config.target === 'local') {
        const fullPath = `${config.directory}/${config.fileName}.${config.format}`.replace(/^\.\//, '');
        if (fullPath.startsWith('/')) {
          // Absolute directory — strip the vault root to make vault-relative.
          const resolvedRoot = await getApi().vault.resolvePath(vaultRoot);
          if (resolvedRoot && fullPath.startsWith(resolvedRoot + '/')) {
            src = fullPath.slice(resolvedRoot.length + 1);
          } else {
            src = fullPath; // outside vault — convertFileSrc can't load it
          }
        } else {
          src = fullPath; // vault-relative — use as-is
        }
      }
      const attrs: Record<string, unknown> = { src, alt: config.fileName };
      if (config.width && config.width > 0) attrs.width = config.width;
      // ponytail: insertContentAt at the captured paste pos — dialog is
      // modal so the doc is frozen while open, pos stays valid.
      editor.chain().focus().insertContentAt(imagePastePos, { type: 'image', attrs }).run();
    } catch (err) {
      console.error('[rich-text] image upload failed:', err);
    } finally {
      URL.revokeObjectURL(imagePastePreviewUrl);
      setImagePasteVisible(false);
      setImagePasteFile(null);
      setImagePastePreviewUrl('');
    }
  };

  const handleImageCancel = () => {
    URL.revokeObjectURL(imagePastePreviewUrl);
    setImagePasteVisible(false);
    setImagePasteFile(null);
    setImagePastePreviewUrl('');
  };

  // External content change (AI / file watcher / reject-revert): apply in
  // place without remounting. emitUpdate:false breaks the loop.
  useEffect(() => {
    if (!editor) return;
    if (!shouldApplyExternalContent(content, loadedContentRef)) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current); // race guard
    const parsed = deserializeToContent(content) ?? emptyDoc();
    editor.commands.setContent(parsed, { emitUpdate: false });
    loadedContentRef.current = content;
  }, [content, editor]);

  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    },
    [],
  );

  // ponytail: Re-render the toolbar on editor selection / state changes so
  // active-state (bold/italic/etc.) highlights update. editor.can() and
  // editor.isActive() are reactive across transactions; bumping a tick on
  // selectionUpdate is the minimal signal. Skipping would leave the toolbar
  // stale until next keystroke. The same tick recomputes the slash-menu state
  // (storage is written here, not in a ProseMirror extension — no extra dep).
  //
  // dismissedFromRef: after Esc closes the menu, the `/` + filter text is
  // left in the doc; without this guard, the next transaction (e.g. cursor
  // move) would re-evaluate computeSlashState, find the same trigger, and
  // immediately reopen — defeating Esc. We suppress reopening until the
  // trigger position changes.
  const [, setToolbarTick] = useState(0);
  const [slashState, setSlashState] = useState<SlashCommandState>(INITIAL_SLASH_STATE);
  const dismissedFromRef = useRef<number | null>(null);
  // ponytail: right-click cell context menu. Trigger is onContextMenu on
  // the editor wrapper — if cursor is in a table, suppress browser menu
  // and show ours; otherwise let the browser handle it (no global
  // hijacking). Menu items reuse TableKit's merge/split/align/header/delete
  // commands — no new ops, no cell-pos lookup needed (these act on the
  // current cell selection).
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  // ponytail: bg-color picker popover. Opened from the cell context menu's
  // "Background color" item; renders a native <input type="color"> (ponytail:
  // native platform picker over a lib — same reasoning as the URL modal).
  // On change, setCellAttribute('background', value) on the current cell
  // selection (preserved across the picker because no transaction moves the
  // cursor). "Clear" sets background to null.
  // ponytail: capture the last CellSelection positions so right-click can
  // restore it. PM's mousedown handler (delegated deeper in the DOM than
  // our React listener) processes the event first and the browser's
  // default action collapses the multi-cell CellSelection to the clicked
  // cell by the time contextmenu fires — leaving editor.can().mergeCells()
  // false when the menu renders. We capture {anchor, head} on mousedown
  // (CellSelection still alive) and re-apply via setCellSelection in the
  // contextmenu handler when the click landed inside the captured rect.
  const pendingCellSelRef = useRef<{ anchor: number; head: number; cellPos: number } | null>(null);
  // ponytail: capture merge/split capability AT contextmenu time (before
  // the async selectionchange collapses the CellSelection). cellCtxItems
  // reads from this state instead of editor.can() — by the time the menu
  // renders, selectionchange has fired and editor.can() returns false.
  const [cellMenuCaps, setCellMenuCaps] = useState<{ merge: boolean; split: boolean }>({ merge: false, split: false });
  // ponytail: page zoom — applied to the editor content wrapper via CSS
  // `zoom` (WebKit-native, Tauri's engine). Toolbar buttons drive it.
  const [zoom, setZoom] = useState(1);
  // ponytail: snapshot pendingCellSelRef at cellCtxItems build time so
  // the item onClick closes over the captured positions. TableMenu's
  // button onClick fires onClose BEFORE it.onClick() — and onClose
  // clears pendingCellSelRef (so a stale snapshot doesn't leak into the
  // next menu). Without this snapshot, onClick would read null and fall
  // into the no-restore else branch, making merge/split a no-op.
  const pendingSnapshot = pendingCellSelRef.current;

  const cellCtxItems: TableMenuItem[] = [
    {
      label: t('editor:table.cellMenu.merge'),
      icon: TableCellsMerge,
      disabled: !cellMenuCaps.merge,
      onClick: () => {
        if (pendingSnapshot) {
          // ponytail: two chains, not one. Tiptap's chainable state
          // caches `selection` at chain-creation time (createChainableState
          // local var, only re-synced via state.tr getter). setCellSelection
          // mutates tr.selection but the next command in the same chain
          // reads stale state.selection → mergeCells sees single cell and
          // no-ops. Splitting forces the second chain to read live state.
          editor?.chain().setCellSelection({ anchorCell: pendingSnapshot.anchor, headCell: pendingSnapshot.head }).run();
          editor?.chain().mergeCells().run();
        } else {
          editor?.chain().focus().mergeCells().run();
        }
      },
    },
    {
      label: t('editor:table.cellMenu.split'),
      icon: TableCellsSplit,
      disabled: !cellMenuCaps.split,
      onClick: () => {
        if (pendingSnapshot) {
          editor?.chain().setCellSelection({ anchorCell: pendingSnapshot.anchor, headCell: pendingSnapshot.head }).run();
          editor?.chain().splitCell().run();
        } else {
          editor?.chain().focus().splitCell().run();
        }
      },
    },
    { label: '---', onClick: () => {} },
    {
      label: t('editor:table.cellMenu.alignLeft'),
      icon: AlignLeft,
      onClick: () => editor?.chain().focus().setCellAttribute('align', 'left').run(),
    },
    {
      label: t('editor:table.cellMenu.alignCenter'),
      icon: AlignCenter,
      onClick: () => editor?.chain().focus().setCellAttribute('align', 'center').run(),
    },
    {
      label: t('editor:table.cellMenu.alignRight'),
      icon: AlignRight,
      onClick: () => editor?.chain().focus().setCellAttribute('align', 'right').run(),
    },
    { label: '---', onClick: () => {} },
    {
      label: t('editor:table.cellMenu.toggleHeaderCell'),
      onClick: () => editor?.chain().focus().toggleHeaderCell().run(),
    },
    { label: '---', onClick: () => {} },
    {
      label: t('editor:table.cellMenu.bgColor'),
      icon: Paintbrush,
      // ponytail: bg-color submenu — 10 concrete hex swatches (neutrals
      // + hues) then a separator then "Custom color…" which opens the
      // existing native <input type="color"> picker. Hex literals, not
      // CSS vars, because setCellAttribute persists the string verbatim;
      // a var(--acc) would survive a theme switch and look wrong.
      submenu: [
        ...[
          '#ffffff', '#f4f4f5', '#a1a1aa', '#52525b', '#000000',
          '#ef4444', '#f97316', '#facc15', '#22c55e', '#3b82f6', '#a855f7',
        ].map((hex) => ({
          label: hex,
          swatch: hex,
          onClick: () => {
            const snap = pendingSnapshot;
            if (snap) {
              editor?.chain().setCellSelection({ anchorCell: snap.anchor, headCell: snap.head }).run();
              editor?.chain().setCellAttribute('background', hex).run();
            } else {
              editor?.chain().focus().setCellAttribute('background', hex).run();
            }
          },
        })),
        { label: '---', onClick: () => {} },
        {
          label: t('editor:table.cellMenu.customColor'),
          icon: Paintbrush,
          colorInput: {
            onChange: (hex: string) => {
              const snap = pendingSnapshot;
              if (snap) {
                editor?.chain().setCellSelection({ anchorCell: snap.anchor, headCell: snap.head }).run();
                editor?.chain().setCellAttribute('background', hex).run();
              } else {
                editor?.chain().focus().setCellAttribute('background', hex).run();
              }
            },
          },
        },
      ],
    },
    {
      label: t('editor:table.cellMenu.clearBg'),
      icon: Eraser,
      onClick: () => editor?.chain().focus().setCellAttribute('background', null).run(),
    },
    { label: '---', onClick: () => {} },
    {
      label: t('editor:table.cellMenu.deleteTable'),
      icon: Trash2,
      danger: true,
      onClick: () => editor?.chain().focus().deleteTable().run(),
    },
  ];
  // ponytail: content wrapper ref for the table +row/+col overlay. This div
  // is the positioned ancestor (relative) of the overlay, but NOT a scroll
  // container — so the overlay's abspos buttons scroll with the content and
  // stay glued to the table (coords are wrapper-relative, scroll-invariant).
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editor) return;
    const rerender = () => {
      setToolbarTick((t) => t + 1);
      const next = computeSlashState(editor);
      const suppressed =
        next.visible && dismissedFromRef.current === next.rangeFrom;
      const effective = suppressed ? INITIAL_SLASH_STATE : next;
      writeSlashState(editor, effective);
      if (!suppressed) dismissedFromRef.current = null;
      setSlashState((cur) =>
        cur.visible === effective.visible &&
        cur.rangeFrom === effective.rangeFrom &&
        cur.rangeTo === effective.rangeTo &&
        cur.filter === effective.filter
          ? cur
          : effective,
      );
    };
    editor.on('selectionUpdate', rerender);
    editor.on('transaction', rerender);
    return () => {
      editor.off('selectionUpdate', rerender);
      editor.off('transaction', rerender);
    };
  }, [editor]);

  // ponytail: register a CAPTURE-phase mousedown listener on view.dom so
  // it fires BEFORE PM's bubble-phase listener. preventDefault on right-
  // click inside the current CellSelection stops the browser's default
  // DOM-caret change, which is what triggers the async selectionchange
  // that collapses the CellSelection before contextmenu renders. React's
  // synthetic onMouseDown can't do this — React delegates at the root
  // container, so PM's listener on contentDOM fires first. The capture
  // phase runs deepest-first, so this runs before PM's bubble handler.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const handler = (e: MouseEvent) => {
      if (e.button !== 2) return;
      const { state } = editor;
      if (!(state.selection instanceof CellSelection)) return;
      const target = e.target as HTMLElement | null;
      const cellEl = target?.closest?.('td, th') as HTMLTableCellElement | null;
      if (!cellEl) return;
      const cellPos = domCellToPos(editor, cellEl);
      if (cellPos == null) return;
      try {
        const rect = selectedRect(state);
        const cr = rect.map.findCell(cellPos - rect.tableStart);
        const inSel =
          cr.left >= rect.left && cr.right <= rect.right &&
          cr.top >= rect.top && cr.bottom <= rect.bottom;
        if (inSel) {
          e.preventDefault();
          pendingCellSelRef.current = {
            anchor: state.selection.$anchorCell.pos,
            head: state.selection.$headCell.pos,
            cellPos,
          };
        }
      } catch {
        // cellPos not in map — let default run
      }
    };
    dom.addEventListener('mousedown', handler, true);
    return () => dom.removeEventListener('mousedown', handler, true);
  }, [editor]);

  return (
    <VaultRootContext.Provider value={vaultRoot}>
    <div className="w-full h-full flex flex-col overflow-hidden bg-panel">
      {/* ponytail: math node chrome. KaTeX CSS handles the .katex layout;
          these rules center block math and add a click-to-edit affordance
          (the Mathematics NodeView's onClick opens the LaTeX modal). */}
      <style>{`
        .tiptap-mathematics-render[data-type="inline-math"] { white-space: nowrap; padding: 0 1px; }
        .tiptap-mathematics-render[data-type="block-math"] { display: block; text-align: center; margin: 0.75rem 0; }
        .tiptap-mathematics-render[data-type="block-math"] .block-math-inner { display: inline-block; }
        .tiptap-mathematics-render--editable { cursor: pointer; border-radius: 2px; }
        .tiptap-mathematics-render--editable:hover { outline: 1px dashed var(--acc, #3a6ef0); outline-offset: 2px; }
      `}</style>
      {editor && (
        <RichTextToolbar
          editor={editor}
          zoom={zoom}
          onZoomChange={setZoom}
          onInsertMath={() => setMathModal({ kind: 'block', pos: null, latex: '' })}
        />
      )}
      <div className="flex-1 overflow-auto">
        <div
          ref={scrollRef}
          className="relative mx-auto max-w-[760px] px-8 py-6 min-h-full [&_.ProseMirror]:outline-none [&_.ProseMirror]:min-h-[60vh] [&_.ProseMirror_p]:my-2 [&_.ProseMirror_h1]:text-2xl [&_.ProseMirror_h1]:font-bold [&_.ProseMirror_h1]:my-3 [&_.ProseMirror_h2]:text-xl [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h2]:my-3 [&_.ProseMirror_h3]:text-lg [&_.ProseMirror_h3]:font-semibold [&_.ProseMirror_h3]:my-2 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6 [&_.ProseMirror_ul[data-type=taskList]]:list-none [&_.ProseMirror_ul[data-type=taskList]]:pl-0 [&_.ProseMirror_blockquote]:border-l-2 [&_.ProseMirror_blockquote]:border-brd [&_.ProseMirror_blockquote]:pl-4 [&_.ProseMirror_blockquote]:text-t3 [&_.ProseMirror_pre]:bg-surf2 [&_.ProseMirror_pre]:rounded [&_.ProseMirror_pre]:p-3 [&_.ProseMirror_code]:bg-surf2 [&_.ProseMirror_code]:px-1 [&_.ProseMirror_code]:rounded [&_.ProseMirror_hr]:border-brd [&_.ProseMirror_a]:text-acc [&_.ProseMirror_a]:underline [&_.ProseMirror_table]:border-collapse [&_.ProseMirror_table]:w-full [&_.ProseMirror_th]:border [&_.ProseMirror_th]:border-brd2 [&_.ProseMirror_th]:px-2 [&_.ProseMirror_th]:py-1 [&_.ProseMirror_th]:bg-surf2 [&_.ProseMirror_th]:text-left [&_.ProseMirror_th]:font-semibold [&_.ProseMirror_td]:border [&_.ProseMirror_td]:border-brd2 [&_.ProseMirror_td]:px-2 [&_.ProseMirror_td]:py-1 [&_.ProseMirror_td]:relative [&_.ProseMirror_th]:relative [&_.ProseMirror_.selectedCell]:bg-accdim [&_.ProseMirror_.column-resize]:cursor-col-resize [&_.ProseMirror_.column-resize-handle]:absolute [&_.ProseMirror_.column-resize-handle]:right-[-2px] [&_.ProseMirror_.column-resize-handle]:top-0 [&_.ProseMirror_.column-resize-handle]:bottom-0 [&_.ProseMirror_.column-resize-handle]:w-1 [&_.ProseMirror_.column-resize-handle]:z-10 [&_.ProseMirror_.column-resize-handle]:cursor-col-resize [&_.ProseMirror_.column-resize-handle:hover]:bg-acc [&_.ProseMirror_img]:max-w-full [&_.ProseMirror_img]:h-auto [&_.ProseMirror_selectednode]:ring-2 [&_.ProseMirror_selectednode]:ring-acc"
          onContextMenu={(e) => {
            if (!editor) return;
            if (!editor.isActive('table')) return;
            e.preventDefault();
            setCellMenuCaps({
              merge: editor.can().mergeCells(),
              split: editor.can().splitCell(),
            });
            setCtxMenu({ x: e.clientX, y: e.clientY });
            // ponytail: selectionchange is async — at contextmenu time
            // editor.state.selection is still the CellSelection, but the
            // browser collapses it on the next task tick and PM syncs
            // state, dropping the selectedCell decoration. Re-apply the
            // captured snapshot after the browser has its say so the
            // highlight survives while the menu is open.
            const snap = pendingCellSelRef.current;
            if (snap) {
              setTimeout(() => {
                editor.chain().setCellSelection({ anchorCell: snap.anchor, headCell: snap.head }).run();
              }, 0);
            }
          }}
          onDragOver={(e) => {
            // ponytail: allow row/col drag drops from the hover handles. We
            // only preventDefault when our custom MIME is on the clipboard —
            // otherwise the editor's default (text/file drop) keeps working.
            const types = e.dataTransfer.types;
            if (
              types.includes('application/x-folyn-table-row') ||
              types.includes('application/x-folyn-table-col')
            ) {
              e.preventDefault();
            }
          }}
          onDrop={(e) => {
            const dt = e.dataTransfer;
            const rowIdx = dt.getData('application/x-folyn-table-row');
            const colIdx = dt.getData('application/x-folyn-table-col');
            if (!editor || (rowIdx === '' && colIdx === '')) return;
            e.preventDefault();
            const target = e.target as HTMLElement | null;
            if (!target) return;
            try {
              if (rowIdx !== '') {
                const trEl = target.closest('tr') as HTMLTableRowElement | null;
                if (!trEl) return;
                const cellEl = trEl.cells[0];
                if (!cellEl) return;
                const pos = domCellToPos(editor, cellEl);
                if (pos == null) return;
                const cmd = moveTableRow({ from: Number(rowIdx), to: trEl.rowIndex, pos });
                cmd(editor.state, editor.view.dispatch.bind(editor.view));
              } else {
                const cellEl = target.closest('td, th') as HTMLTableCellElement | null;
                if (!cellEl) return;
                const pos = domCellToPos(editor, cellEl);
                if (pos == null) return;
                const cmd = moveTableColumn({ from: Number(colIdx), to: cellEl.cellIndex, pos });
                cmd(editor.state, editor.view.dispatch.bind(editor.view));
              }
            } catch {
              // swallow — bad drop shouldn't crash the editor
            }
          }}
        >
          {/* ponytail: zoom applied on a wrapper INSIDE scrollRef, not on
              scrollRef itself — TableControlsOverlay is a sibling of this
              div (child of scrollRef) and computes positions from
              getBoundingClientRect() (visual post-zoom coords) minus
              scrollRef's rect. If scrollRef itself were zoomed, overlay
              buttons (positioned in pre-zoom local coords) would drift by
              a factor of `zoom`. Keeping the overlay un-zoomed means its
              local coords match visual coords and handles stay glued. */}
          <div style={{ zoom }}>
            <EditorContent editor={editor} />
          </div>
          {editor && <TableControlsOverlay editor={editor} containerRef={scrollRef} />}
        </div>
      </div>
      {editor && (
        <RichTextSlashMenu
          editor={editor}
          state={slashState}
          onInsertMath={(kind) => setMathModal({ kind, pos: null, latex: '' })}
          onClose={() => {
            if (slashState.visible) dismissedFromRef.current = slashState.rangeFrom;
            setSlashState(INITIAL_SLASH_STATE);
          }}
        />
      )}
      {ctxMenu && (
        <TableMenu
          items={cellCtxItems}
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => {
            setCtxMenu(null);
            pendingCellSelRef.current = null;
            setCellMenuCaps({ merge: false, split: false });
          }}
        />
      )}
      {mathModal && editor && (
        <RichTextMathModal
          editor={editor}
          pos={mathModal.pos}
          initialLatex={mathModal.latex}
          initialKind={mathModal.kind}
          onClose={() => setMathModal(null)}
        />
      )}
      <ImagePasteDialog
        visible={imagePasteVisible}
        previewUrl={imagePastePreviewUrl}
        currentFilePath={filePath}
        vaultRoot={vaultRoot}
        onConfirm={handleImageConfirm}
        onCancel={handleImageCancel}
      />
      <TableConvertDialog
        visible={tableConvert.visible}
        summary={tableConvert.summary}
        onResolve={resolveTableConvert}
      />
      <MarkdownConvertDialog
        visible={markdownConvert.visible}
        preview={markdownConvert.preview}
        onResolve={resolveMarkdownConvert}
      />
    </div>
    </VaultRootContext.Provider>
  );
}

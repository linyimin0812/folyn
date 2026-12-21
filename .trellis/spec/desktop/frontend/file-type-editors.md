# File Type Editor Patterns

> Patterns for building custom editors for file types beyond plain text/markdown.

---

## Custom Editor Registration

A file type is a `FileTypeProvider`: the presentation modes it offers, and
which one a file opens in. Builtins live in `src/components/file-types/<type>/index.ts`
(discovered by `registry.ts`); an extension registers the same shape from its
module's `handlers` map.

```typescript
// src/components/file-types/html/index.ts
import type { FileTypeProvider } from '../types';

const handler: FileTypeProvider = {
  id: 'html',
  extensions: ['html', 'htm'],
  needsFileContent: true,
  defaultMode: 'preview',
  modes: [
    { id: 'visual', kind: 'component', component: HtmlVisualEditor }, // ← receives EditorProps
    { id: 'source', kind: 'shell-editor' },                           // ← the host's CodeMirror
    { id: 'preview', kind: 'component', component: HtmlPreview },     // ← receives PreviewProps
  ],
};
```

- `kind: 'shell-editor'` — the host's CodeMirror. Core owns it; a provider
  never gets the view (`editorLanguage` names a grammar to borrow,
  `editorAccessory` lays a component over it).
- `kind: 'component'` — the provider's own component. Under the `preview` id
  it renders inside PreviewPane (cursor sync); under any other id it fills
  the editor area.
- `kind: 'split'` — two sibling modes side by side; the shell owns the layout.
- The mode switch shows every mode that is not `hidden`. A provider with one
  mode shows no switch — there is no host-side list of types to hide it for.

### Convention: ⌘F in-document find follows the shell-editor pane

**What**: the shared in-document FindBar (⌘F) is eligible exactly when the
active tab's CURRENT mode renders the host CodeMirror pane — the active
`shell-editor` mode (`showCodeMirror`), or a split whose left side is the
shell editor (`showCodeMirrorInSplit`, incl. a `hidden` left mode such as
`unsupported-text`'s edit) — plus markdown tabs in every mode (their
preview-jump branch walks `data-source-line` nodes only the markdown preview
renders). The gate is the pure predicate `isFindEligible`
(`components/work-area/findEligibility.ts`, unit-tested; WorkArea renders the
bar from it — `WorkArea.find.test.tsx` covers the wiring).

**Why**: everything below the gate is editor-generic — `findInDoc` matcher,
`findMarks` decorations, `scrollEditorToLine` jumps — so any shell-editor
mode gets find for free, and a provider must NOT wire its own search into a
shell-editor mode. Component-mode editors own their own search instead
(json viewer / html visual source canvas use `searchPanelState.ts`); a code
tab in preview mode (CodeFileViewer) has no editor on screen, so ⌘F is a
no-op there by design. Non-markdown tabs render FindBar result rows via
`docKind="text"` (line number only — no heading breadcrumb); jumps always
take the editor branch, never the preview branch.

**Rules**:
- A provider adding a shell-editor mode inherits ⌘F find automatically — do
  not install a custom search panel for that mode.
- Find-jump preview routing is markdown-only; a non-markdown split must land
  jumps in the editor (WorkArea gates the branch on
  `activeTab?.fileType === 'markdown'`).
- Keep the predicate pure (no store imports) so the gate stays unit-testable
  without mounting WorkArea.

In `WorkArea`, the Markdown outline is the first pane in the content row.
The editor/preview resize ratio uses the range from the outline's measured
right edge to the content row's right edge. Outline auto-collapse measures
the full content row, including the outline. The editor's one-pixel border
draws the split divider. The six-pixel drag hit area overlaps both panes.

### Convention: open-time view mode (`defaultMode` + caller override)

**What**: the mode a file opens in is resolved in `openFile`
(`services/editorIoService.ts`) as a supported `options.viewMode`, else
`getDefaultMode(handler)`. Markdown declares `edit / live / split / preview`
(`defaultMode: 'preview'`). The `live` and `split` modes are gated by the
`editorPrefsStore.enableMarkdownLiveMode` / `enableMarkdownSplitMode`
preferences; `getSupportedModes` and `resolveSupportedModes` drop disabled
modes, so the top bar, command palette, cycle shortcut, restore normalization,
and extension file view all treat them as unavailable. `WorkArea` falls back
to the handler default when the active tab's mode becomes unavailable.
Every open entry point (file tree, global search, doc links, drag-drop /
Open-With / external picker / typed-path input (⌘P path mode + pet-panel
search path mode), session restore) goes through `openFile` without
an override, so the handler's `defaultMode` IS the de-facto default for every
entry point. Typed paths resolve through the shared
`services/pathInputService.ts` + `hooks/usePathQuery.ts` pipeline (path-shaped
detection reuses `isExternalPath`; dirs register as external folders via
`openExternalPaths`, which now accepts ANY absolute path — the $HOME-only
guard was removed with PRD 11-28-open-external-path). External files opened
this way are ALSO registered in the Files-panel 外部/external section (see
"Sidebar external section contract" below). Only two flows know the file they open is freshly created and pass an override:
the create-new-file flow (`SidebarActions.confirmNewItem` →
`handleFileClick(path, name, { viewMode })`), where a freshly created markdown
doc opens `preferredMarkdownWriteMode()` (live when enabled, else split, else
source editing) while an existing md opens `'preview'` (reading-first); and the
demo-example first open (empty-state 「试用示例」 button →
`work-area/exampleDoc.ts` → `openExternalPaths([path], { viewMode:
preferredMarkdownWriteMode() })`), which writes `~/.folyn/examples/folyn-demo.md`
(write-if-missing) before opening. Both overrides use
`detectFileType(path) === 'markdown'`-equivalent context (the example file is
`folyn-demo.md`), not a bare extension check, so an Open-With preference
routing .md elsewhere is respected. `openExternalPaths`' optional
`opts?.viewMode` (editorIoService.ts) forwards ONLY to the file branch and
ONLY when the tab is created — re-opening an existing tab restores its saved
mode; callers that pass no opts get byte-identical legacy behavior.

**Why**: `defaultMode` is the single knob for "what does opening this type
look like"; a per-entry-point default would need ~30 `openFile` call sites to
each decide, and only flows that just created the file on disk know it is new
(the demo example and create-new-file both write the file before opening it).

Restored-session and re-opened tabs validate the PERSISTED `viewMode` through
`normalizeRestoredViewMode(mode, fileType)` (services/editorIoService.ts): a
saved mode can outlive the handler that offered it or be turned off by the
Markdown mode preferences, and an unsupported mode resolves to no mode in
WorkArea, i.e. a blank pane. The helper maps stale/disabled/undefined modes to
`getDefaultMode(handler)`. All four
restore paths go through it: `restoreOpenTabs` file tabs and web tabs,
`restoreExternalTabs`, and `openFile`'s existing-tab re-activation (which
rewrites the tab's `viewMode` so later activations keep the invariant).
Handlers that still offer a mode keep their saved mode (markdown's restored
`split` and markmap's `split`). Pinned by `editorIoService.openFileViewMode.test.ts`
(file-tab restore, external-tab restore, re-open existing tab,
markmap-split preserved).

### Sidebar external section contract

The Files panel renders ONE unified external section (folders + files,
`components/sidebar/ExternalSection.tsx`), pinned between the search box and
the vault tree (`shrink-0`, own `max-h` + overflow) so it stays visible
without scrolling when the vault tree is long. Registration contract:

- `openExternalPaths`' file branch (and ONLY it — clicking a file inside a
  registered external-folder tree does NOT re-register) calls
  `store/externalFileStore.ts` `addFile(path)`: dedupe by exact path, MRU
  move-to-front, persisted via `storageClient` key `externalFiles`.
- `init()` (FilesPanel mount) re-verifies each path with `exists()` —
  sequentially awaited (vitest vi.mock + concurrent dynamic-import trap) —
  and trim-persists, so deleted files drop out.
- Rows whose path is under a registered external folder are NOT rendered
  (they are reachable in that folder's tree; separator-agnostic prefix
  check `p === f.path || p.startsWith(f.path + '/') ||
  p.startsWith(f.path + '\\')`); removing the folder re-exposes the row.
- Row click → `openFile(path, name)` — same no-override entry contract as
  every other open; `×` removes the list entry only (tabs untouched).

Visual isolation from the vault tree: the section root renders as a light
`bg-surf` band with top/bottom `border-brd` hairlines (`pb-1` keeps the last
row off the bottom hairline), and the band disappears with the section — an
empty section leaves no separator trace. The sticky header's background is
`bg-surf` (not `bg-panel`) so rows scrolling inside the section never show
through beneath it.

#### Drag-to-import contract (external rows → vault folders)

Every external item row — folder root rows, tree sub-dir rows, tree
sub-file rows, MRU file rows — is a mouse-drag source. `ExternalSection`
forwards row `onMouseDown` to the `onExternalDragStart` prop; FilesPanel
wires it to `useDragDrop`'s `handleExternalMouseDown`. `useDragDrop`
tracks the drag `origin` (`'vault' | 'external'`) and dispatches on
mouseup by origin:

- **vault origin** → `moveFiles(paths, targetDir)` (unchanged behavior);
- **external origin** → `importToDir(paths, targetDir)`, wired to
  `useImportFlowStore.getState().startImportTo` — the SAME import loop as
  `startImport` (statKind file/dir routing → PasteConflictDialog conflicts
  with applyToAll → copyExternalFileToVault / overwriteExternalFileToVault /
  copyExternalDirToVault → result toast), minus the folder picker: the drop
  point already names the target. Single path only — external rows have no
  selection state, so there is no multi-drag.

**Drop targets are scoped to the vault tree.** `elementFromPoint` hit →
`closest('.sb-vault-tree')` FIRST — the marker class FilesPanel adds to the
vault tree's `.sb-body` scroll container. (The marker matters: `.sb-body`
alone is NOT unique — SessionsPanel and EvidenceViewer reuse it for its
scrollbar styling; they are never co-visible with a files-panel drag today,
but a future co-visible reuser would silently become a "drop = root"
target, so the scoping must be structural, not accidental.) Only on a hit
is the nearest `[data-dirpath]` within it resolved (row's dir, or its
enclosing dir wrapper for file rows), else `''` (vault root). Anything
outside that container — external rows themselves (they carry `data-dirpath`
but sit outside the vault tree), other panels, window — yields `null` = no
target, the drop is a no-op (ghost cleaned, no highlight, no highlight
residue). This scoping is also what prevents vault-internal move drags from
mis-targeting an external absolute path when hovered over an external row
(pre-drag-import quirk).

Same ghost / dragOverDir highlight / suppressHover / window-blur cleanup
as vault drags (one drag system, two dispatch origins). Ghost label for a
single item is `leafName(path)` (separator-agnostic basename — Windows
external paths included). Clicks, context menu, and the `×` button keep
working: the 5px drag threshold tolerates click jitter, and
`handleExternalMouseDown` ignores mousedown on interactive elements
(`.ft-actions, .ft-rename-input, .ft-act-btn, input, button`).

Reference: `apps/desktop/src/components/sidebar/useDragDrop.ts`,
`apps/desktop/src/components/sidebar/ExternalSection.tsx`,
`apps/desktop/src/components/sidebar/FilesPanel.tsx`,
`apps/desktop/src/store/importFlowStore.ts` (`startImportTo`),
`apps/desktop/src/utils/leafName.ts`

#### Drag-out to the OS (desktop / Finder / WeChat)

The same drag sources can leave the window: once the pointer crosses the
webview boundary while an active drag is in progress, `useDragDrop` drops its
ghost/highlight/target state and calls `dragOutFiles(paths, origin)` instead
of continuing an in-window move/import. Moving back inside the window or
releasing the button afterwards must not resume a vault drop; the native
drag session owns the gesture from that point.

`FilesPanel` wires `dragOutFiles` to `services/fileDragOut.ts`, which resolves
vault-relative paths against the active local vault root (`tauri` / cloned
`github`; other providers resolve to `[]`), resolves external `~/` /
`$HOME` paths, then invokes `drag_out_files`. The Rust command validates
absolute paths and starts a native **Copy** drag session (source files stay
in the vault); failures surface the sidebar `dragDrop.dragOutFailed` toast.

Reference: `apps/desktop/src/services/fileDragOut.ts`,
`apps/desktop/src-tauri/src/commands/drag_commands.rs`

### Common Mistake: `/`-only basename in tab/file names

**Symptom**: a Windows path opened via any external channel (`C:\Users\x\notes.md`)
produces a tab whose title is the FULL path instead of `notes.md`.

**Cause**: extracting the name with `p.slice(p.lastIndexOf('/') + 1)` (or
`basename`-style `/`-only splitting). Since the $HOME guard was removed,
absolute Windows paths flow through `openExternalPaths`/`openFile` on every
channel, and backslashes survive `normalizePathQuery` by design (the
unescape rule only strips `\` before space/quote/backslash).

**Fix / Prevention**: use the shared util `utils/leafName.ts` —
`leafName(absPath)` trims trailing separators, then takes
`Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1` (no separator →
whole string). All path→display-name call sites (`editorIoService.openExternalPaths`,
`externalFolderStore`, `externalFileStore`) go through it — do NOT inline the
formula again. Same pattern applies anywhere a user-supplied path is reduced
to a display name (e.g. `CliSettings.tsx` adapter paths). Regression test:
`services/editorIoService.test.ts` → "windows path → tab name".

**Behavior edges** (all intentional, tested in
`services/editorIoService.openFileViewMode.test.ts`):
- Re-opening an existing tab always restores that tab's saved `viewMode`
  (per-tab persistence of manual switches) — an override is ignored there.
- `background: true` opens carry the tab's mode but never touch the global
  `viewMode`.
- `WorkArea.tsx`'s reconcile (switching to a tab with no saved mode) falls
  back to `getDefaultMode(handler)` — changing a handler's `defaultMode`
  changes that fallback too.

**Contract**: `openFile(filePath, name, options?: { viewMode?: ViewMode; ... })`
— `viewMode` is only consulted when the tab is CREATED.

**Contract**: a `component` mode under an editing id receives `EditorProps`:
```typescript
interface EditorProps {
  content: string;          // Current file content
  tabId: string;            // Unique tab ID (for key prop)
  filePath: string;         // File path on disk
  onChange: (content: string) => void;  // MUST call on each change
  onSave: () => void;       // Called when save completes
}
```

Reference: `src/components/file-types/html/index.ts`, `src/components/file-types/excalidraw/index.ts`,
`packages/extension-sdk/src/presentation.ts`

---

## AI File-Change Routing for Custom Editors

When the AI panel modifies a file, the CLI writes the file to disk and emits a `file_change` event. `aiStore.addFileChange` hands it to the injected `EditorFileChangeApplier`, which routes by whether the target tab's provider has a `shell-editor` mode:

```ts
// apps/desktop/src/services/fileChangeApplier.ts
const handler = getHandlerById(tab.fileType);
if (usesShellEditor(handler)) {
  // CodeMirror tabs: enter diff review; DiffReviewBar handles accept/reject
  useDiffReviewStore.getState().enterDiffReview(change.path, change.oldContent, change.newContent);
} else {
  // Custom editors (drawio, excalidraw, rich text, ...): apply directly and
  // bump externalContentVersion so WorkArea remounts the editor.
  useDiffReviewStore.getState().setContentExternal(tabId, change.newContent);
}
```

**Why branch on the shell editor**: `DiffReviewBar` is mounted inside `EditorPane`, which only renders for a `shell-editor` mode. A custom component editor has no Accept button, so `enterDiffReview` would set diff state nobody can act on; applying directly makes the AI's change show up live.

**Why `setContentExternal`**: it bumps `externalContentVersion`, which changes WorkArea's remount key `${activeTab.id}-${externalContentVersion}` and recreates the editor component. That is required for editors whose content prop is mount-only (excalidraw's `initialData`); editors with their own reload path (drawio, markmap) remount harmlessly.

**Trade-off (marked `ponytail:` in source)**: custom editors have no accept/reject UI; AI changes auto-apply. Users undo in-editor. A per-type diff UI is the upgrade path.

**Real-time granularity ceiling**: `file_change` events fire once per completed Write/Edit tool call in `packages/cli-adapter/src/claudeAdapter.ts:244,283`, carrying the full new file content (re-read from disk). Token-level streaming of file content is NOT supported by the architecture. The best achievable granularity is per-tool-call: each `file_change` triggers one live reload. If the AI uses one big Write call per modification, the editor sees only the final state; if the AI uses multiple Edit calls, the editor shows intermediate states.

Reference: `apps/desktop/src/store/aiStore.ts`, `apps/desktop/src/components/work-area/WorkArea.tsx`, `packages/cli-adapter/src/claudeAdapter.ts`, `packages/cli-adapter/src/types.ts` (`FileChange`)

---

## CodeMirror Editor Lifecycle on Tab Switch (in-place doc swap)

`FolynEditor` (`apps/desktop/src/editor/EditorView.tsx`) is an **uncontrolled** CodeMirror wrapper: the `EditorView` is created once in a mount effect with `[]` deps and reads `initialContent` / `filePath` / `initialCursorLine` / `initialScrollTop` only at mount. Prop changes do NOT re-sync the live editor.

**Tab switch = in-place `view.setState`, NOT a remount.** `EditorPane` keys `FolynEditor` with `${showLineNumbers}-${tabSize}-${wrapColumn}-${editorFont}-${editorFontSize}` — **`activeTab.id` is intentionally absent** so switching tabs (id changes, prefs unchanged) does not change the key and does not unmount the editor. A `[filePath]` effect calls `view.setState(EditorState.create({doc: initialContent, extensions: buildState(...)}))` to swap the document in place — no `view.destroy()` / `new EditorView()`, no DOM churn.

**Why `[filePath]` and not `[initialContent]` as the effect dep**: a user edit updates `tab.content` → `initialContent` prop changes but `filePath` does not. Depending on `initialContent` would treat every user edit as a tab switch and `setState` away the live edit. `filePath` changes iff the active tab actually changed; that render's `initialContent` is the new tab's content.

**`swapRef` guard (mandatory)**: `view.setState` fires the `updateListener` with `docChanged=true`. Without a guard, `handleUpdate` would call `onChangeRef(newContent)` → `updateTabContent(newTabId, …)` → the just-switched-to tab gets marked dirty. `swapRef` is set `true` before `setState` and cleared on `queueMicrotask` after `setState` + cursor/scroll restore; `handleUpdate` returns early while `swapRef.current` is true, silencing the spurious `onChange` / cursor-writeback / word-count for the swap tick. This mirrors the drawio `loadedXml` + tiptap `setContent({emitUpdate:false})` anti-loop pattern, adapted to CodeMirror's imperative `setState`.

**Scroll-persistence debounce race (the trailing-edge trap)**: `persistScrollTopRef` debounces `setEditorScrollTopForTab` by 200ms (scroll fires every frame). The debounced flush originally wrote to `getState().activeTabId` at **flush time**; a tab switch in the <200ms window flipped `activeTabId` before flush, so the scrolled tab's last scrollTop landed on the *new* tab and the scrolled tab's `editorScrollTop` stayed stale → wrong viewport on return. Fix: capture `activeTabId` at **schedule time** in the `viewportChanged` branch and pass `(top, tabId)` through the debounce; the flush calls `setEditorScrollTopForTab(tabId, top)`, writing to the tab the user was actually scrolling. (`setCursorPosition` is synchronous, so it has no such race.) Ceiling: a sub-200ms tab return (scroll → switch away → switch back within the debounce window) shows the pre-flush viewport; the pending flush updates the stored `editorScrollTop` afterward but does not re-apply it. Rare; matches prior behavior.

**Language + cursor/scroll restore**: `buildState` / `loadLanguage` / `restoreCursorScroll` are extracted as `useCallback`s shared by the mount effect and the tab-switch effect. `loadLanguage` reconfigures `langCompartment` for the new `filePath` (JSON lint / DBML SQL fallback / `LanguageDescription.matchFilename`). `restoreCursorScroll` applies the tab's saved `cursorLine` / `editorScrollTop` (persisted continuously to the tab object via `editorViewState` store while editing) with the same rAF-deferred `scrollTop` the mount path uses.

**No EditorState cache**: the previous tab's `EditorState` is discarded on switch; the new one is rebuilt (doc re-parsed, syntax tree rebuilt). This keeps memory at one live state (vs. a per-tab cache, which would match the "keep every editor mounted" memory cost). The win over the old key-remount path is the EditorView / DOM / extension-init fixed cost; parsing still happens because the doc changed.

**First-run skip**: the `[filePath]` effect runs once on mount; a `firstRunRef` skips it (the mount effect already built the view) to avoid a redundant `setState`.

**Version-history snapshot view**: `VersionHistoryContentView` passes a synthetic `snapshotTab` whose `id` encodes the selected snapshot key. Switching snapshots changes `snapshotTab.id`, which remounts the parent `<EditorPane key={snapshotTab.id}>` subtree (the live editor's in-place path does NOT apply here — snapshots share the live tab's `filePath`, so the `[filePath]` effect would not fire on a snapshot change; the parent-provided key is the remount trigger). Read-only is enforced via `EditorState.readOnly.of(true)`.

Reference: `apps/desktop/src/editor/EditorView.tsx`, `apps/desktop/src/components/work-area/EditorPane.tsx`, `apps/desktop/src/components/work-area/VersionHistoryContentView.tsx`, `apps/desktop/src/store/editorViewState.ts` (cursor/scroll persistence)

---

## Markdown Live Editing

The Markdown provider offers `edit`, `live`, and `preview` in that order. `live` and `edit` use the same shell editor. `FolynEditor` reconfigures its live `Compartment` on mode changes, keeping the current `EditorState.doc`, selection, and history. WorkArea parks the already-mounted editor during a reading round trip on the same tab and only registers an active editor handle while its editing view is visible.

Inline formatting uses viewport-scoped view decorations. Table and rich-block replacements provide decorations directly from a state field because these replacements affect document height. Image decorations cover the image syntax plus its trailing `<!-- width=N -->` marker run so the marker never renders as text — the marker contract lives in `markdown-rendering.md` → "Image resize writeback". Source edit positions come from the CodeMirror document. Preview `data-source-line` attributes support cross-view navigation. The preview aligns to the incoming source line as windowed chunks settle, and reader input cancels alignment.

Live editing and reading share the typography, color palette, column width, and block styling in `styles/markdown-preview.css`. The inline formatting plugin in `MarkdownLivePreviewExtension` starts in `pointer` mode. Both `select.pointer` and generic `select` transactions during a primary mouse press stay in this mode. WebKit may collapse a selection before mouseup. Revealing markers during that intermediate update moves the hit target under the pointer. Keyboard selection switches the mode to `keyboard`, which reveals markers only for **collapsed carets** inside the source span. An explicit formatting command (`input.format`, e.g. the link shortcut whose selection is the hidden URL placeholder) switches it to `format`, which reveals markers for a selection wholly inside the span. A range selection never reveals markers in `pointer` or `keyboard` mode. Revealed markers carry the quiet `.cm-live-syntax` treatment instead of inheriting heading/strong display scale. Inactive code uses the reading highlighter, while table and block editing controls stay out of document flow. Use CodeMirror line padding for vertical spacing so its measured line height includes the space.

### Live source editing and selection stability

`markdownLiveSource.ts` owns the one block whose rendered surface is replaced by raw Markdown (`from`, `to`, `kind`). `markdownLiveSourceExtension` must be part of the live Compartment before the other live providers (they read its field; unit tests that assemble one provider directly include it too). It is the single source of truth for the blocks, table, container and inline-decoration providers. It is entered by:

- an explicit Edit source action on a code block, diagram, formula, image or container, or the table menu;
- `FolynEditorHandle.revealLiveSource` (used by FindBar, outline and document-link navigation), which calls `revealRangeForSource` in `markdownLiveSourceReveal.ts` to find an enclosing hidden table/fence/container/image/formula;
- the **authoring guard**: a user edit (input/delete/undo/redo) whose changed lines complete block syntax while a single collapsed caret lands inside it opens that block as source. `BLOCK_START_HINT`, `TABLE_RULE_HINT`, `INLINE_MATH_HINT` and `IMAGE_HINT` plus a check of the inserted text gate the resolver — only a completing keystroke (or a repairing deletion) resolves, so later prose typing on the same line does not trigger a full parse. This keeps a widget from materializing under the cursor mid-typing (an open container, a just-closed fence, a new table delimiter row).

On document changes the open range is re-resolved from the collapsed caret against the current parse, so a table row added in source extends the table and a newline moved outside it ends source editing. Otherwise the state ends when no selection range intersects it or an explicit action clears it.

A non-collapsed selection is never an entry point. Range selections keep block widgets mounted. Because CodeMirror's selection layer paints under atomic widgets, the source extension's ViewPlugin toggles `.cm-live-selected` on hosts carrying `data-live-from` / `data-live-to`, and CSS paints one inert `--rd-sel` veil over the rendered surface (controls keep their higher z-index). The same `--rd-sel` colors inline text selection; an unfocused selection recedes by tone only. The inline-decoration plugin refreshes on selection changes only while the reveal mode is not `pointer` (or when the mode itself changes), so pointer selections cannot trigger decoration work or layout changes; the block/table state fields ignore selection-only transactions; focus changes never recompute live decorations. Pointer mode also keeps blank source lines compact instead of expanding the line under a click; keyboard-mode collapsed carets may reveal their empty line.

Rendered fenced code blocks offer an explicit Delete code block action. It verifies the widget's current source and removes both fence lines and their contents in one isolated history transaction. The caret moves to the start of the deleted range.

Live editing scopes the first `Mod-a` in a focused fenced code block to its Markdown source, including both fences. Clicking rendered code focuses the block for this shortcut; the shortcut opens that block in the shared source-editing state so the selection is visible. A second `Mod-a` expands the selection to the whole document. The standard document selection applies outside a code block and in source mode.

`commitPendingEdit()` publishes the active table-cell draft to the current editor document. It returns a boolean for an immediate result or a promise while an input method is composing. Explicit save and view or tab switches wait for the result. A conflict leaves the draft available. The per-tab auto-save timer writes committed text. `saveFile` queues writes to the same file and only clears dirty state when the current tab still contains the saved snapshot.

The live grid reads field boundaries from Lezer's GFM table delimiters and cells. It renders the header width and preserves extra source fields when editing the grid. Single-cell edits replace one source range. Row and column commands update the table in one isolated history transaction. A caret restored inside a rendered table moves to an adjacent source line. A range selection crossing the grid leaves it rendered; table source opens through the table menu, a navigation target hidden inside the table, or the authoring guard while a new table is being typed. Active inline diff review exposes source and its per-hunk controls. A detached table draft remains available in the recovery panel.

An explicit table source edit shows a Preview table action above the parsed table. It returns to the grid even when the table fills the document. Moving the caret outside the parsed range or editing a cell in another table also returns to the grid. The active range follows the current parse so a new blank line after the table counts as outside it.

Live table discovery traverses list items. The renderer uses the table syntax nodes' text with the container prefixes removed. Source edits use the original coordinates and retain each existing line's prefix. Inserted rows use the separator's continuation prefix.

After inserting a row or column, the grid opens a draft in the new row at the selected column or in the new column at the selected row. The previously active draft commits before the insertion. An empty draft reserves enough width to display the caret in a horizontally scrolling table.

The active cell uses a transparent textarea with the cell's typography. Its rendered content reserves the original row height and column width while the user types. The textarea soft-wraps at the cell width and fits its content when opened, on input, and when the width changes. Soft wraps leave the Markdown source on one line.

Cell activation never select-alls on the mouse path — the first keystroke must not wipe the cell. A click resolves its coordinates via `document.caretRangeFromPoint` while the rendered content is still in the cell (before the input swap), walks the cell's text nodes into a clamped offset, and places a collapsed caret there; unresolvable hits (no API, synthetic clicks, padding, empty cells) land at the end of the value. Keyboard activation (Enter/Space/F2 on the cell, Tab navigation) keeps the spreadsheet "type to replace" select-all. The caret contract is pinned in `MarkdownLiveTableExtension.test.ts`.

Each cell cancels left-button `mousedown` default behavior before the event reaches CodeMirror (except for an open draft textarea), and its `click` handler cancels the cell's native default action. A canceled mousedown prevents the browser from focusing/scrolling a partially visible cell and makes CodeMirror's `eventBelongsToEditor` reject the event, so a grid click can never become a document selection or trigger `placeTableCaret` relocation. The draft input and restored cell/menu-trigger focus use `preventScroll`; native text selection inside an open draft is untouched.

The live grid renders `<br>` as a line break like the reading pipeline. `renderedTableRows` enables raw HTML and then applies the existing restrictive DOMPurify allow-list, which strips scripts, handlers, and unsupported tags. The textarea decodes bare `<br>` variants to newlines and retains variants with attributes as source text. Enter inserts a newline in drafts opened with explicit breaks and commits other drafts. Tab and blur commit, and Escape cancels. Key events for these actions stay within the draft. The WorkArea Esc guard finds the textarea through `cm-live-table-draft-input`.

Commit compares the draft against the decoded original to preserve untouched break spellings. Actual newlines are encoded as `<br>` before calling `markdownLiveTableCellChange` to keep the table row on one source line. The click-caret walk counts each rendered `br` as one character to match the decoded value. `MarkdownLiveTableExtension.test.ts` covers the draft and its commit behavior.

The row and column menu keeps a native disclosure in the table and mounts the open panel beside the CodeMirror scroller. The panel stays above cell drafts and outside the scroller's clip. It anchors to the trigger, opens upward when that side has more room, and scrolls internally if neither side fits. The panel counts as inside for outside-click dismissal. Escape closes it and restores focus to the trigger. The widget removes its listeners and panel when destroyed.

Container directives (`:::name … :::`) render in live mode through the full reading pipeline. `markdownLiveContainers.ts` scans the document line by line: an open line carries `B ≤ indent ≤ B+3` where `B` is the enclosing content base — the content column of the Lezer ancestor chain (ListItem marker width, Blockquote marker, else 0), with a lazy-continuation escape so an unindented paragraph line inside a list item does not inflate the base — then 3+ colons, then a name (`[A-Za-z][-\w]*` — no space between colons and name, no trailing colons) followed by whitespace, `{`, `[`, or end of line; a close line is colons only with at least the innermost open's count (`:::` does not close `::::a`); nesting emits only the outermost block, and a line dedented below an inner container's base pops the stack top BEFORE close/open checks, so an outer container can never swallow trailing lines remark leaves outside it (nested-container boundary, verified against real remark-parse@11 + remark-directive@3.0.1). Lines covered by Lezer `FencedCode`/`CodeBlock`/`HTMLBlock`/`Table` nodes are immune, so a literal `:::` in fenced code is not a container; a top-level 4-space indent is CodeBlock-immune (remark agrees). An unclosed container runs to its parent's end — base 0 to document end, base > 0 to the first following non-blank line with indent < B — matching remark's unclosed-directive semantics instead of dropping the block as raw text. An unfinished open fence while typing is guarded by the authoring guard above (an input transaction enters source in the same transaction), not by dropping the block or by the selection gate. The scan semantics remain a simplified subset of micromark-extension-directive: corner-case open lines remark rejects (bare trailing text, a space before `{attrs}`, attributes before a label) are still accepted — harmless because the widget renders those regions through the same remark pipeline both views use, so live and reading show the same text. A container inside a blockquote (`> :::a`) is never scanned — fail-open to source, a documented gap.

A container is active when it is not intersected by the shared source-editing range (`activeContainerBlocks(state, source)` in `markdownLiveContainers.ts`); selection does not affect it. Active containers get one block-replace widget rendering the source with `renderMarkdownBody` and `buildPreviewComponentMap` — the same callouts, resolved images, code blocks, and tables as reading. In-container write-backs (image resize, code edit) dispatch a whole-container-range replacement guarded by readOnly, composition, inline diff, and a stale-source check: the widget renders the base-stripped slice (`stripContainerIndent`) and every write-back restores each line's original prefix via `restoreContainerIndent` — the strip/restore round-trip must be byte-identical, blank lines included, so a write-back never silently rewrites the container's untouched lines. Each `ContainerDirectiveBlock` records its `base`, and the active-widget `sameContent` comparison includes it. Opening a container for source editing exposes the whole container as one raw slice; nested code/math/image/table widgets are suppressed inside the source range (`markdownLiveSourceIntersects`) rather than layered over the raw Markdown. All three rich-block consumers skip their own decorations inside active containers — the blocks field skips image/code/math widgets, `readTables` skips tables (the table field reparses when the shared source range or syntax tree changes), and the inline-styling plugin skips marks and blank-line hiding — so the container widget can never overlap another block replace. The container display carries the `md-preview` class for reading typography; `.cm-markdown-live .cm-live-block-container .md-preview` resets `zoom: 1` because the scroller-level live zoom must not apply twice.

Live list markers align with reading's native `outside` markers: `.cm-live-list-marker` uses `text-align: end`, so the marker's trailing edge hugs the content column and multi-digit ordered markers overflow left like native ones. Continuation lines (lines 2..N of the parent ListItem range) get `cm-live-list-continuation` (`cm-live-task-item` on task items) with `padding-inline-start: var(--md-list-indent)`, so a multi-line list item's follow-up lines align with the content column instead of column 0; line classes are unconditional while the marker REPLACE follows the inline reveal mode (keyboard collapsed caret / contained format command), and the item-spacing adjacency selector covers `continuation + item` as well as `item + item`.

### Live-view zoom (shared with reading)

Live-view zoom is the reading view's mechanism, not a second one.
`usePreviewZoom(enabled, el: HTMLElement | null)` takes the ELEMENT (state),
not a ref: CodeMirror's `.cm-scroller` only exists after the mount effect, so
`FolynEditor` publishes `view.scrollDOM` as `liveScrollEl` state inside the
mount effect (cleared in the destroy cleanup; a key-remount republishes).
PreviewPane mirrors this with a `bodyEl` state twin of its `bodyRef`. The
hook sets `--md-zoom` on that scroll container; CSS applies
`zoom: var(--md-zoom, 1)` to the `.cm-wrapper .cm-markdown-live
.cm-scroller` ITSELF (the scroller reads its own var) with NO size
compensation: standardized zoom (WebKit ≥16.4 — the model the reading view
already observes, "zoom divides the available width") resolves a zoomed
element's OWN percentage/auto sizes against the containing block CONVERTED
to the element's local units, so CM's base sizing (`height: 100%`, block
auto width — index.css sets neither) already yields local W/z × H/z →
visual W×H; a `width/height: calc(100% / var(--md-zoom, 1))` would
double-divide (local W/z²) and collapse the editor toward the top-left as
zoom rises (the「不是居中缩放」re-report; research/live-zoom-cursor-fix.md
addendum 追加二). The zoom
MUST cover the whole scroller, not just `.cm-content`: CodeMirror's
cursor/selection layers (`.cm-cursorLayer`/`.cm-selectionLayer`) are
`.cm-content`'s SIBLINGS under `.cm-scroller`, and CM 6.41's scale
detection (`getScale(view.contentDOM)` in `measure()`) counter-transforms
them with `scale(1/z)` and computes layer marker coords with
`scrollTop·scaleY` — math that only holds when the zoom covers the layers.
A content-only zoom leaves the caret/selection drawn at ~position/z with
scroll-dependent drift. Reading keeps its inner zoom (`.prev-body` →
`.md-preview`) because it has no layers. The content column uses plain
`width: min(var(--md-column-width), calc(100% - 4rem))`: its percentage
basis is the scroller's LOCAL content width (≈ (W−g)/z), so the local
column shrinks ∝1/z and the visual column is `min(col·z, W−g−4rem·z)` —
never wider than the viewport, centered, re-wrapping on zoom: the §12
column exactly, matching reading's viewport-capped semantics (a
calc(100%·z − 4rem) would instead pin the LOCAL column constant and make
the visual one overflow for z ≳ 1.4). The zoom VALUE
is shared and persisted via `appearanceStore.mdPreviewZoom` (clamped 0.5–3):
reading and live show the same zoom, and round trips keep it. Enable gates:
reading `active && viewMode === 'preview' && markdown && !markmapMode`;
live `markdownLive && active`. Source mode is excluded — the editor font
size governs there. When either hook disables it, it REMOVES the
`--md-zoom` property so the CSS fallback (1) restores 1:1 geometry.

CodeMirror geometry: the zoomed element is now the scroller CM's own
ResizeObserver watches, and its visual box is invariant (standardized zoom
keeps own percentage/auto sizes at visual W×H without any calc), so the
stale-geometry risk during a zoom gesture is CM's SCALE DETECTION
(`scaleX/scaleY` that drives the layer counter-transform), not the
heightmap — zoom ease frames change `--md-zoom` without any scroll event,
and `view.measure()` must re-run to re-detect. Two safety nets re-measure:
a `ResizeObserver` on `view.contentDOM` → `view.requestMeasure()` (created
with the view, disconnected on destroy, jsdom-guarded) and a remeasure
effect on `mdPreviewZoom` commits. Do not drop either when touching zoom or
the mount effect. The hook's anchor scroll compensation divides the visual
delta by the scroll container's OWN zoom (`ownZoom(el)`, measured as
`getBoundingClientRect().width / offsetWidth` — the same technique as CM's
own `getScale`; 0-width and non-finite ratios fall back to 1) because
scroll offsets are local css units when the container itself is zoomed;
reading's `.prev-body` has own
zoom 1, so the division is a no-op there.

Anchor selection and the pin are containment-first + NEAREST-fallback +
fractional (research/live-zoom-cursor-fix.md addendum 追加三): the walk
descends into the child whose rect CONTAINS the gesture point, or — for
points in a block gap, beside the column, or in the end-of-document
padding, where no child rect contains it — the child with the smallest
squared outside-distance (dx/dy clamped at 0; zero-area rects, e.g. CM's
cursor/selection layers, are skipped). Containment-only walking returned
the whole `.cm-content` (or null → `firstElementChild`) for those points,
pinning the DOC TOP (tens-of-px drift). The pin is fractional WITHIN the
anchor: `anchorY` = the pinned visual y and
`anchorFrac = (y − rect.top) / rect.height` (may be <0/>1 — off-rect
points extrapolate), and both compensation sites apply
`delta = r.top + anchorFrac·r.height − anchorY` before the `ownZoom`
division — identical to the old top-pin when the anchor's height is
unchanged, exact when line heights grow under zoom. `anchorEl`,
`anchorY`, `anchorFrac` are assigned together at the FIRST input of a
gesture and cleared together when it settles, so a fresh gesture always
re-measures all three. `findAnchorEl`/`ownZoom` are module-private to the
hook — cursor-sync and gap-compensation walk their own trees and are
unaffected. Pinned by
`EditorView.markdownLive.test.tsx` (stored value applied
on attach, shortcut zoom updates the var and store, var removed when
leaving live, source mode inert) and `usePreviewZoom.test.ts` (own-zoom
division, nearest-fallback extrapolation, frac pin under anchor height
change).

### Live selection across soft wraps

Keep CodeMirror's own `posAtCoords` and `posAndSideAtCoords` for Live Markdown.
Zoom the entire scroller, including the cursor and selection layers. CodeMirror
measures the two edges of each visual row at the editor margins, outside the
centered text column. In a scrolled WebKit document, `caretRangeFromPoint`
can return a valid DOM position at offset zero for both margins. Mapping
those hits to source offsets collapses a wrapped selection into one rectangle.
`EditorView.markdownLive.test.tsx` covers that case using `RectangleMarker.forRange`.

Use `drawSelection({ drawRangeCursor: false })` in the Live compartment to keep
the insertion caret and suppress blinking at the moving end of a selection.
Source mode retains the default range cursor.

### Markdown tool buttons (Topbar)

The three markdown tools (markmap, outline, presentation — that order) live
in the Topbar next to the view-mode segment, in ONE module,
`apps/desktop/src/components/work-area/markdownTools.tsx` (`MarkdownTools`),
rendered by `Topbar` when the active document is markdown in the Vault editor
or an extension-hosted file view and the active mode is not `edit`/source.
The panes themselves render NO right-middle floating rail — PreviewPane and
EditorPane are bare.

`markmapMode` is a field on the `editorViewState` store (runtime-only), not
PreviewPane state. The Topbar markmap click ENTERS the mindmap view from
live mode:
`setMarkmapMode(true)` then `useEditorStore.getState().setViewMode('preview')`
— the `runAfterActiveEditorEdit` path commits pending live table-cell edits
before the switch, and `setViewMode` persists the per-tab mode. WorkArea
clears `markmapMode` when `shownViewMode` leaves `'preview'`, so the flag is
strictly a reading-view state (the enter path goes TO preview, so the clear
effect never trips it). In reading/split the button toggles `markmapMode` in
place; extension-hosted file views use their own mode store passed through
`MarkdownTools`' `onModeChange`. Outline toggles the shared `outlineVisible`
flag; presentation calls the shared `togglePresentationMode` (which routes
extension pages through the extension file view store).
`markmapAssetBase` stays PreviewPane-local (derived from the tab path).
Pinned by `Topbar.test.tsx` (visibility + all three actions),
`WorkArea.find.test.tsx` (clear + enter), `PreviewPane.scroll.test.tsx`
(flag → `data-markmap`), `editorViewState.test.ts` (setter semantics).

### Fullscreen presentation from live mode is the live editor, not the deck

`presentationMode` (editorViewState store) is routed by MODE, not a
second flag: `liveFullscreen = presentationMode && markdownLive` renders
the already-mounted EditorPane fullscreen (root gets
`fixed inset-0 z-[200] bg-bg`) — a STYLE change, never a remount, so
cursor/scroll/undo stay intact and ⌘S/zoom keep working. Presentation
entered from READING (or any non-live mode) renders the read-only
`PresentationOverlay` deck exactly as before. Pinned by
`EditorPane.fullscreen.test.tsx` + `WorkArea.find.test.tsx`.

Rules the implementation depends on:

- **`editorActive` stays true during liveFullscreen** (find routing,
  docLineJump, activeEditorHandle must not drop) — WorkArea gates it with
  `!(presentationMode && !markdownLive)`, so non-live presentation keeps
  the historical deactivate-everything behavior.
- **Esc exits fullscreen** via a window CAPTURE-phase listener (capture
  beats editor keymaps). Guards that must SKIP the exit: an open code
  focus view (`.md-code-focus-overlay`), image lightbox
  (`.image-lightbox`), an open table-cell draft
  (`.cm-live-table-draft-input` — the class the table extension puts on
  the draft `<input>`, so Esc cancels the draft instead), the live-table
  conflict panel (`.cm-live-table-conflict:not([hidden])` — every live
  table widget carries a hidden notice, hence the `:not([hidden])`), and
  **IME composition** (`e.isComposing || e.keyCode === 229`) — Esc during
  CJK composition must cancel the composition, not exit fullscreen.
- Fullscreen covers the Topbar; the fullscreen surface keeps ONLY a
  top-right presentation exit button (`FullscreenPresentationButton`, same
  title/toggle as the Topbar button — outline/markmap are pointless under a
  `fixed inset-0` layer) — one exit semantic with Esc.
- **FindBar must stay reachable**: in liveFullscreen WorkArea passes
  `elevated` to FindBar (`.md-find-bar-elevated { z-index: 210 }`), above
  the fullscreen layer's z-200, same stacking context. ⌘F during the
  READ-ONLY deck is refused instead — the deck's root carries the
  `presentation-overlay` class that WorkArea's ⌘F gate queries
  (`.md-code-focus-overlay, .image-lightbox, .presentation-overlay`).
  That class was missing for a long time (the gate never matched, find
  opened invisibly under the deck) — keep it on the deck root.
- **Pet hide/restore is shared** by both fullscreen modes via
  `usePresentationPetHide({ enabled })` (Tauri-guarded `pet.hide()`,
  restore on unmount, late-async-hide self-restore bookkeeping). The
  hook is `enabled`-gated at the CALL SITE — PresentationOverlay passes
  nothing (mounted == presenting); EditorPane passes `!!fullscreen`.
  Never call it unconditionally from an always-mounted pane: it hid the
  always-on-top pet during ALL editing until the `enabled` gate landed.

## Markdown Source-Mode Table Editing (Tab/Enter cell navigation)

`MarkdownTableExtension` (`apps/desktop/src/editor/extensions/MarkdownTableExtension.ts`) gives the CodeMirror markdown source editor cell-navigation keys inside piped GFM tables — the piece the paste converter (`detectMarkdownTable` etc.) never covered:

- **Tab** → next cell; row end wraps; past the last row appends an empty row (cursor at its first cell, after `| `). **Shift-Tab** → reverse; before the table's first cell falls through.
- **Enter** → next row same column; last row appends; an **all-empty body row** is deleted instead and the cursor exits the table (mid-table: into the next row's same column; below the table: onto the following line).
- Every hijacked key **realigns the whole block**: `markdownTableToMarkdown(table, { pad: true })` pads columns to display width (CJK = 2, `displayWidth`), keeps separator `:---:` markers, fills separators with dashes to column width, re-prefixes the block's common indent (list-item tables survive). One dispatch = one undo step (`userEvent: 'input'`).

### The keymap precedence trap (bit the list extensions)

**Keymap facet order = extension registration order within a precedence level; `buildKeymap` chains same-key handlers in that order and `runHandlers` stops at the first `true`.** `defaultKeymap` (Enter → newline) and `indentWithTab` are registered in `commonExtensions` BEFORE `markdownExtensions` — a plain `keymap.of` registered later for the same key is **dead code** (verified empirically: `listEnterExtension`/`listTabExtension` have never actually hijacked Enter/Tab in the app; their tests only call the handlers directly). Any keymap that must beat a common one needs **`Prec.highest`** — the pattern `EscExitExtension` and `codeBlockKeymap` already use. Autocomplete's completion keymap is also `Prec.highest` but registered earlier, so an open completion tooltip still wins Tab/Enter (desirable).

### Takeover conditions (everything else falls through)

Single cursor (no range), not `state.readOnly`, not inside a fenced/indented code block (`syntaxTree` walk to `FencedCode`/`CodeBlock` — requires `markdown()` to be loaded, which it is in the app), the maximal run of row-like lines around the cursor contains a **first (line, separator) pair** whose line is at/above the cursor (lines above the pair are a paragraph), and the cursor is inside a cell **field** (`splitRowSpans().fields`): `start ≤ c ≤ end` — a cursor ON an interior pipe belongs to the left cell; on the leading pipe or past the line end it falls through (that's the escape hatch). Row-like = `trimStart().startsWith('|')` — bare tables and blockquoted tables (`> | a |`) never hijack.

### Position-aware parsing (`splitRowSpans`)

`@folyn/markdown-table` exposes `splitRowSpans(line, {allowBare}) → { cells, fields }` — same cell semantics as `parseTableRow` (which now delegates), plus raw `[start, end)` field spans in **passed-line coordinates**. Cursor math never guesses: field spans come from the same escaped-pipe/code-span/emphasis state machine that splits cells. `markdownTableToMarkdown` **never truncates** over-long rows (widest row defines cols — data preservation for realign; GFM renders truncated, source stays a superset).

### Ceilings (ponytail notes)

- Combining marks count 1, ZWJ sequences unmodeled in `displayWidth` — upgrade to a wcwidth port if exotic scripts misalign.
- Two adjacent tables without a blank line are ONE table (GFM); the later "header" acts as a data row.
- Prose-with-pipes directly above a table is excluded via the first-pair rule, matching GFM.
- Enter/Tab inside a table where the syntax tree is unavailable (no language) is not fence-guarded — only relevant outside the app.

Reference: `apps/desktop/src/editor/extensions/MarkdownTableExtension.ts`, `packages/markdown-table/src/markdownTable.ts` (`splitRowSpans`/`displayWidth`/`markdownTableToMarkdown`), `apps/desktop/src/editor/EditorView.tsx` (`markdownExtensions` wiring)

---

## Draw.io Editor (`.drawio` / `.dio`)

`.drawio` files use `react-drawio`'s `DrawIoEmbed` component, which wraps `https://embed.diagrams.net` in an iframe and communicates via postMessage. Unlike GrapesJS (host-driven canvas), DrawIoEmbed owns its iframe and exposes:
- **`xml` prop** — when this changes, DrawIoEmbed's internal `useEffect` (deps `[isInitialized, xml, csv, autosave]`) postMessages a `load({xml, autosave})` action to the iframe → drawio replaces its diagram. No DOM destroy.
- **`onAutoSave({xml, ...})` event** — fires on every edit when `autosave: true` is set. Carries the current diagram XML. This is the write-back hook.
- **`onLoad` event** — fires when drawio finishes loading content.

### Pattern: `loadedXml` + `loadedXmlRef` to break the write-back loop

Naively passing `xml={content}` causes a loop: user edits → `onAutoSave({xml: A})` → `onChange(A)` → `editorStore.updateTabContent` → `content` prop becomes A → `xml` prop changes → DrawIoEmbed reloads the iframe → disrupts undo history, scroll, focus. The fix is a ref that tracks "what we last handed to DrawIoEmbed":

```tsx
// apps/desktop/src/components/file-types/drawio/DrawioEditor.tsx
const [loadedXml, setLoadedXml] = useState(content);
const loadedXmlRef = useRef(content);

// External content change (AI / file watcher): reload the iframe.
useEffect(() => {
  if (content !== loadedXmlRef.current) {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current); // race guard — see below
    loadedXmlRef.current = content;
    setLoadedXml(content);
  }
}, [content]);

// User edit: update the ref ONLY (not setLoadedXml), so the content-prop
// effect above sees content === loadedXmlRef.current after our own onChange
// flows back via updateTabContent — no iframe reload on user edits.
const handleAutoSave = useCallback((data: { xml?: string }) => {
  if (!data?.xml) return;
  loadedXmlRef.current = data.xml;
  if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  saveTimerRef.current = setTimeout(() => {
    onChangeRef.current(data.xml!);
  }, 1000);
}, []);

return (
  <DrawIoEmbed
    autosave
    xml={loadedXml}
    urlParameters={{ dark: theme === 'dark' }}
    onAutoSave={handleAutoSave}
  />
);
```

**Why not `useState(content)` freeze + remount (excalidraw pattern)**: excalidraw uses `useState(() => parseContent(content))` and relies on WorkArea's remount-on-`externalContentVersion`-bump to handle external changes. DrawIoEmbed could do the same, but each remount destroys and recreates the iframe → full-page flicker. The `loadedXml` pattern avoids remounts entirely — AI changes flow through `updateTabContent` → content-prop effect → `setLoadedXml` → DrawIoEmbed's internal `xml`-dep useEffect → postMessage reload. Smooth.

### Gotcha: autosave-timer race with external content changes

When an external content change (AI modification) arrives while the user's autosave debounce timer is pending, the stale timer fires `onChangeRef.current(staleXml)` AFTER the iframe reloaded with the new content. This overwrites the AI's change on disk AND reloads the iframe with the stale value, defeating the AI flow. The fix is to clear `saveTimerRef` in the content-prop effect before reloading the iframe (shown above). The user's unsaved in-iframe edits are lost by design (matches the `ponytail:` no-accept/reject-UI shortcut).

### Ponytail ceiling: online embed

`DrawIoEmbed` defaults to `https://embed.diagrams.net` (public CDN). Requires internet at edit time; CDN downtime breaks the editor (file XML persists on disk, no data loss). Upgrade path: bundle drawio-desktop web assets (~30MB) into `apps/desktop/public/drawio/` and pass `baseUrl="/drawio/index.html"` to `DrawIoEmbed`. Defer until offline use is a real requirement.

Reference: `apps/desktop/src/components/file-types/drawio/DrawioEditor.tsx`, `apps/desktop/src/components/file-types/drawio/index.ts`, `node_modules/react-drawio/dist/index.js` (DrawIoEmbed source for `xml`-dep useEffect + `onAutoSave` event shape)

---

## Internal Mode Switching

The HTML editor exposes multiple internal modes (visual/source). Its mode is derived from the global editor store's `viewMode`, owned by the Topbar segment. `WorkArea` renders preview mode via `HtmlPreview`; `HtmlVisualEditor` handles `visual` and `source`.

```tsx
// HtmlVisualEditor.tsx
type EditorMode = 'visual' | 'source';

function viewModeToMode(viewMode: string): EditorMode {
  return viewMode === 'source' ? 'source' : 'visual';
}

export function HtmlVisualEditor({ content, onChange }: EditorProps) {
  const viewMode = useEditorStore((state) => state.viewMode);
  const mode = viewModeToMode(viewMode);
  const currentContentRef = useRef(content);

  const handleChange = useCallback((newContent: string) => {
    currentContentRef.current = newContent;
    onChange(newContent);
  }, [onChange]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="flex-1 flex flex-col overflow-hidden">
        {mode === 'visual' && (
          <GrapesEditor content={currentContentRef.current} onChange={handleChange} />
        )}
        {mode === 'source' && (
          <SourceEditCanvas content={currentContentRef.current} onChange={handleChange} />
        )}
      </div>
    </div>
  );
}
```

**Key**: Use `currentContentRef.current` to pass the latest content when switching modes, preventing content loss between canvases. Each canvas manages its own external-vs-user update detection internally — `SourceEditCanvas` diffs the incoming `content` against its CodeMirror doc and suppresses its own change emission during a programmatic swap; `GrapesEditor` is mount-once and never re-reads `content`, so no feedback loop is possible. There is no shared dirty flag between canvases.

Reference: `src/components/file-types/html/HtmlVisualEditor.tsx`, `src/components/file-types/html/GrapesEditor.tsx`

---

## GrapesJS Visual Editor Architecture

The HTML visual mode is a React shell (`GrapesEditor.tsx`) around a GrapesJS editor instance managed by the `useGrapesEditor.ts` hook. Unlike a raw-iframe + host-bridge design, GrapesJS owns the canvas iframe and all in-canvas interaction (selection, drag, rich-text editing, undo/redo, Style/Trait/Layer managers) internally — the host only mounts GrapesJS panels into React-owned container refs and serializes the result.

### Component layout

```
┌──────────────────────────────────┬────────────────┐
│                                  │ styles|layers  │
│   GrapesJS canvas (flex: 1)      │ |traits (260px) │
│   (iframe, GrapesJS-managed)     │ (only when     │
│                                  │  element       │
│                                  │  selected)     │
└──────────────────────────────────┴────────────────┘
```

`GrapesEditor.tsx` holds the DOM refs (`containerRef`, `stylesRef`, `selectorsRef`, `layersRef`, `traitsRef`) and a right-side tabbed panel (`样式` / `图层` / `属性`) that is shown only while a component is selected. The panel container divs are **always mounted** (hidden via the `hidden` class, not unmounted) so the React refs survive show/hide cycles and GrapesJS can attach its managers into them once during the mount-once effect.

### Lifecycle (`useGrapesEditor.ts`)

The hook is **mount-once**: `content` and `onChange` are captured into refs so the GrapesJS lifecycle is not torn down and re-initialized when the parent re-renders. Content echoed back via `onChange` is never fed back into `editor.setComponents` (that would create a write loop).

1. **Init**: `grapesjs.init(createGrapesConfig({...refs}))`, then `registerCustomBlocks(editor)`.
2. **Load content**: `parseHtmlForGrapes(content)` → `editor.setComponents(parsed.bodyContent)` + `editor.setStyle(parsed.styleBlocks.join('\n'))`. A `suppressChangeRef` flag blocks the change pipeline during programmatic load so the input is not echoed back.
3. **On `load`**: `injectExternalLinks(editor, parsed.headContent)` re-injects `<link rel="stylesheet">` tags from the original `<head>` into the canvas iframe, then `injectCanvasScrollbarHide(editor)` hides iframe scrollbars, then `suppressChangeRef` is released.
4. **Change events**: `component:update`, `component:add`, `component:remove`, `component:drag:end`, `styleUpdate`, `style:custom`, `undo`, `redo` are wired to a debounced (500ms) `scheduleContentExtraction` that calls `editor.getHtml()` + `editor.getCss()` → `reconstructHtml(parsed, html, css)` → `onChange(full)`. `component:drag:move` is intentionally NOT wired (fires continuously during drag).
5. **Selection tracking**: `component:select` updates `hasSelection` and bumps a monotonic `selectionTick` (only on non-null selections) so the React shell can show/hide the right panel and reset a user-closed state on each new selection.
6. **Unmount**: `flushFinalContent()` cancels the pending debounce timer and emits the latest `reconstructHtml(...)` BEFORE `editor.destroy()` — so a mode switch before the debounce fires still persists the latest in-memory state.

### Content pipeline (`grapesContentPipeline.ts`)

GrapesJS edits only `<body>` components and the CSS rules; the surrounding document structure is preserved outside the editor and re-attached on serialization.

```typescript
export interface ParsedHtml {
  doctype: string;        // '<!DOCTYPE html>' or ''
  htmlAttrs: string;      // attrs on <html> (e.g. ' lang="en"')
  headContent: string;    // <head> children EXCLUDING <style>/<script> (meta/title/link)
  styleBlocks: string[];  // innerText of each <style> block
  bodyContent: string;    // <body> innerHTML with all <script> tags stripped
  bodyAttrs: string;      // attrs on <body>
  scriptBlocks: string[]; // innerText of every <script> tag in the document
}

export function parseHtmlForGrapes(rawHtml: string): ParsedHtml
export function reconstructHtml(parsed: ParsedHtml, grapesHtml: string, grapesCss: string): string
```

`parseHtmlForGrapes` uses `DOMParser.parseFromString(rawHtml, 'text/html')` and walks `doc.head.childNodes` and `doc.body`, splitting nodes into `styleBlocks` / `scriptBlocks` / `headContent` / `bodyContent`. It is robust to malformed input — on parser failure it falls back to treating the whole string as body content.

`reconstructHtml` reassembles `doctype + <html> + <head> (headContent + a single <style> of merged CSS) + <body> (grapesHtml + scripts)`:

- **CSS merge**: GrapesJS's `getCss()` already serializes the full CssComposer model (including everything fed to `setStyle` on mount), so the original `<style>` blocks are NOT re-appended verbatim — that would compound the file size on every save. Only at-rules GrapesJS may not round-trip faithfully (`@keyframes` / `@font-face` / `@import` / `@charset` / `@namespace`) are filtered out of the originals and re-appended.
- **Scripts**: re-inserted verbatim as the last children of `<body>` (matching end-of-body loading semantics).

### Output cleanliness

GrapesJS's `getHtml()` / `getCss()` produce output free of editor-internal artifacts — no host-injected bridge scripts, no `data-folyn-id` tracking attributes, no edit-mode classes. There is no host-side `stripArtifacts` step; serialization is clean by construction.

### Security / script handling

GrapesJS loads content into its own canvas (not a raw iframe with an injected host bridge). Script safety is enforced by the content pipeline, not by sandbox attributes:

- `parseHtmlForGrapes` extracts **all** `<script>` tags (head and body) into `scriptBlocks` and never hands them to `editor.setComponents()`.
- The editor canvas therefore never executes page scripts during editing.
- `reconstructHtml` re-attaches the original scripts verbatim on save, so the file on disk retains them.

### Persistence

Folyn owns persistence via the Zustand editor store; GrapesJS's own `storageManager` is disabled (`storageManager: false` in `createGrapesConfig`). The `onChange` callback from `useGrapesEditor` flows into `editorStore.updateTabContent()` → autosave → `vault.writeFile()`. When the file changes on disk externally, `editorStore`'s `externalContentVersion` increments and `WorkArea` remounts `HtmlVisualEditor` (via `key={tabId}-${version}`), re-initializing GrapesJS with the new content.

### Undo/Redo

GrapesJS provides a fine-grained `UndoManager` internally; `undo` and `redo` events are wired into the same debounced content-extraction pipeline. There is no host-side snapshot stack — the host does not need to track history at all.

Reference: `src/components/file-types/html/GrapesEditor.tsx`, `src/components/file-types/html/useGrapesEditor.ts`, `src/components/file-types/html/grapesContentPipeline.ts`, `src/components/file-types/html/grapesConfig.ts`

---

## GrapesJS Panel Configuration

`createGrapesConfig(opts)` (in `grapesConfig.ts`) builds the config handed to `grapesjs.init()`:

- **Panels disabled** (`panels: { defaults: [] }`): the React shell renders its own toolbar; no GrapesJS built-in top bar.
- **Storage disabled**: Folyn's store owns persistence.
- **Managers mounted into React refs**: `styleManager.appendTo`, `selectorManager.appendTo`, `layerManager.appendTo`, `traitManager.appendTo`. (BlockManager is left at its default hidden container — the React shell no longer renders a block-library sidebar; `registerCustomBlocks` still mutates the registry.)
- **DeviceManager**: three devices (`桌面` / `平板` 768px / `手机` 375px).
- **Canvas styles**: external font stylesheet injected into the canvas iframe.
- **i18n**: `locale: 'zh'` with a Chinese message map covering StyleManager property labels, trait labels, layers, selectors, and device names.
- **StyleManager sectors**: 6 sectors — `字体` (typography), `背景` (background), `尺寸` (dimensions), `间距` (spacing), `边框` (border), `布局` (layout) — covering the full CSS surface area specified in prd §4.3.
- **Plugin**: `grapesjs-blocks-basic` with `flexGrid: true`.

Helper exports in the same file:

- `injectExternalLinks(editor, headContent)` — re-injects `<link rel="stylesheet">` from the parsed head into the canvas iframe on `load`.
- `injectCanvasScrollbarHide(editor)` — injects a `<style data-folyn="canvas-scrollbar-hide">` into the iframe `<head>` to suppress scrollbars while keeping wheel/trackpad scrolling.

Reference: `src/components/file-types/html/grapesConfig.ts`, `src/components/file-types/html/grapesBlocks.ts`

---

## Theme Adaptation

`grapesTheme.css` maps GrapesJS's CSS classes to Folyn's design-system CSS variables (`--panel`, `--surf`, `--surf2`, `--brd`, `--hov`, `--acc`, `--accdim`, `--t1`/`--t2`/`--t3`, `--inp`). Because every override references `var(--xxx)`, light/dark theme switching is automatic via the `[data-theme]` attribute on the root — no JavaScript intervention is needed. The file is imported once by `useGrapesEditor.ts` alongside `grapesjs/dist/css/grapes.min.css`.

Reference: `src/components/file-types/html/grapesTheme.css`

---

## CSV Preview (in-house, `.csv` only)

`.csv` preview is rendered by an in-house React component (`apps/desktop/src/components/file-types/csv/CsvFileViewerPreview.tsx`) — no third-party renderer. It uses `papaparse` (already a direct dep) for parsing and `@tanstack/react-virtual` for row windowing.

### Scope: `.csv` only — XLSX / ODS / Office live in `extensions/file-viewer`

XLSX / ODS / PDF / Word / PPT / OFD / RTF / ODT previews are handled by the **standalone `extensions/file-viewer` extension** (iframe-hosted `OfficeFileViewer.tsx`), which keeps its own copy of `@file-viewer/react` + `@file-viewer/preset-office` + the renderer-* packages. The desktop app does NOT depend on `@file-viewer/*` anymore — that suite was ~12MB of dead weight once CSV moved in-house.

### Visual conventions (mirror the previous spreadsheet renderer)

To preserve behavior parity with the previous `@file-viewer/react` + `e-virt-table` renderer, the in-house component implements:
- **Density**: `rowHeight=22`, `headerHeight=22`, `fontSize=12` (Excel-like).
- **Index/row-number column**: fixed left, width auto-scales by total-row digit count, clamped to `[28, 80]` px via `computeIndexColumnWidth()`.
- **Data column width-fill**: data columns use `minmax(80px, 1fr)` in a CSS grid template, distributing remaining container width evenly across all data columns (the previous renderer needed a `pnpm patch` to set `widthFillDisable: false`; the in-house component does this by construction).
- **Hidden scrollbar track**: `scrollbar-width: none` + `::-webkit-scrollbar { width: 0; height: 0; }` on the scroll container (scroll still works, no visible gutter).

### Selection model

- **Single cell**: click a data cell → `{ kind: 'cell', row, col }`.
- **Whole row**: click the index column → `{ kind: 'row', row }`.
- **Whole table**: `Cmd/Ctrl+A` when focus is inside the pane → `{ kind: 'all' }`.
- No rectangular drag selection (intentional — out of MVP scope).

### Clipboard routing (macOS WKWebView workaround)

WKWebView's `navigator.clipboard.writeText` fails inside Tauri, and the macOS Edit menu's `Cmd+C` accelerator preempts the webview `keydown` handler. The component installs a **document-level `copy` event listener** (not `keydown` — the menu dispatches a native `copy` event, not a `keydown`):

```ts
document.addEventListener('copy', (event) => {
  // Only intercept when focus is inside the pane and there's a programmatic
  // selection (DOM text selections fall through to native copy).
  if (!root.contains(event.target) && !root.contains(document.activeElement)) return;
  if (window.getSelection()?.toString()) return; // native text selection → fall through
  if (selection.kind === 'none') return;
  const text = serializeRangeAsTSV(rows, selection);
  event.preventDefault();
  if (event.clipboardData) event.clipboardData.setData('text/plain', text);
  void writeClipboardTauriFirst(text);
});
```

`writeClipboardTauriFirst` is a three-step fallback chain: `@tauri-apps/plugin-clipboard-manager.writeText` → `navigator.clipboard.writeText` → hidden textarea + `document.execCommand('copy')`. The Tauri path is gated on `globalThis.__TAURI_INTERNALS__` (matches the established Tauri-runtime check pattern).

### No pnpm patch needed

The previous renderer required `patches/@file-viewer__renderer-spreadsheet@2.1.17.patch` plus a `pnpm.overrides` entry to enable width-fill and auto-size the index column. The in-house component does both by construction (CSS grid template + `computeIndexColumnWidth`), so the patch, the override, and the `@file-viewer/renderer-spreadsheet@2.1.17` pin are all gone from `package.json`.

### Parsing contract

- `papaparse` with `dynamicTyping: false` (all cells render as text — matches the previous renderer).
- No `header: true` — the first row is data, not a header (the previous renderer also had no header concept; the index column on the left serves as the row label).
- papaparse strips UTF-8 BOM natively, so the previous `\uFEFF` BOM-prepend workaround (needed for SheetJS) is deleted.
- Ragged rows (mismatched column counts) are handled by papaparse default: missing trailing fields → empty strings.

### Out of scope

- Non-UTF-8 encodings (GBK / Big5 / Shift_JIS) — papaparse is UTF-8-only; non-UTF-8 CSV will mojibake.
- Column width / row height drag-resize.
- Rectangular drag selection.
- Keyboard arrow-key selection extension.

Reference: `apps/desktop/src/components/file-types/csv/CsvFileViewerPreview.tsx`, `apps/desktop/src/components/file-types/csv/CsvFileViewerPreview.test.tsx`

---

## DBML ER Diagram (`.dbml`)

DBML lives in the `extensions/dbml` extension, not the host. It edits in the
host's CodeMirror (highlighted as SQL), and renders an ER diagram preview via
`@dbml/core` (parse) + `d3-force` (layout, `erLayout.ts`) + **`@antv/x6` v3**
(rendering — `ErDiagramX6.tsx`), inside the extension's own iframe so those
dependencies never enter the host bundle.

### Handler registration

```typescript
// extensions/dbml/src/index.tsx
const provider: FileTypeProvider = {
  id: 'dbml',
  label: 'DBML',
  priority: 5000,
  extensions: ['dbml'],
  needsFileContent: true,
  editorLanguage: 'SQL',                    // host CodeMirror borrows the SQL grammar
  editorAccessory: DbmlStyleStatusButton,   // persisted-style button over the editor
  defaultMode: 'split',
  modes: [
    { id: 'edit', kind: 'shell-editor' },
    { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
    { id: 'preview', kind: 'component', component: DbmlFrame },
  ],
};
```

### SQL highlighting for `.dbml`

`@codemirror/language-data` has no DBML grammar. The provider's
`editorLanguage: 'SQL'` makes `EditorView.tsx` load the SQL description from
the shared `languages` array for files of this type — no host branch names
`.dbml`. DBML-specific keywords (`Table`/`Ref`/`Enum`/`Indexes`) are not in
SQL's keyword set, so they render as plain identifiers; a Lezer grammar for
DBML is out of scope.

### Parser: `@dbml/core` (pin `8.3.1`)

- **Version pin is mandatory**: `@dbml/core`'s npm `latest` dist-tag points at `9.0.0-alpha.2`; a bare `@dbml/core` installs the alpha. Pin `"@dbml/core": "8.3.1"` (no `^`) in `apps/desktop/package.json`.
- **Bundle size**: ~15 MB minified — the package bundles antlr4-generated SQL parsers (MySQL/Postgres/MSSQL/Oracle/Snowflake) that cannot be tree-shaken. `parseDbml.ts` therefore lazy-loads it via `await import('@dbml/core')` on first ER preview open, so the rest of the app's first-paint is unaffected.
- **Build memory**: terser minifying the 15 MB chunk exhausts Node's default 4 GB heap → OOM. The `build` script sets `NODE_OPTIONS=--max-old-space-size=8192`.
- **API**: `Parser.parse(str, 'dbml')` is synchronous and returns a `Database`. Use `db.export().schemas[0]` to get plain JSON (avoids circular refs on class instances).
- **Cardinality**: DBML uses operators (`>` `<` `-` `<>`), NOT `[1:*]` bracket syntax (brackets throw a syntax error in 8.3.1). Each `ref.endpoints[i].relation` is `'1'` or `'*'`; for `>`/`<` the endpoints are reordered so ep0 is always the `'1'` side. Read `endpoint.relation` directly; ignore operator direction.
- **Errors**: parse failures throw `CompilerError`; `err.message` is `undefined` — read `err.diags[i].message` + `err.diags[i].location.start.line/column`. Semantic errors sometimes have an empty `message`; fall back to a line-based message.

Reference: `src/components/file-types/dbml/parseDbml.ts`, `src/components/file-types/dbml/erLayout.ts`, `src/components/file-types/dbml/ErDiagramX6.tsx`, `.trellis/tasks/07-03-er-diagram-file-type-with-dbml-syntax/research/dbml-core-api.md`

### Renderer: `@antv/x6` v3 + `manhattan` router (`ErDiagramX6.tsx`)

Table/enum cards are `@antv/x6-react-shape` `register()`-ed React components positioned by `erLayout.ts`'s `layoutEr()` (d3-force). Relationship edges use x6's `manhattan` router (the only *obstacle-aware* built-in router — `er`/`normal`/`orth` ignore other nodes entirely) with **per-edge** `excludeNodes: ['t:${fromTable}', 't:${toTable}']` so the edge's own endpoints don't block its own port-adjacent start/end points (x6 3.1.7's shared obstacle-map cache key already includes `excludeNodes`, so per-edge values correctly force a rebuild — this is not a caching bug to "fix" again).

> **Gotcha — silent fallback draws straight through cards**: `manhattan`'s A* returns `null` when it can't find an accessible start/end point (e.g. two *unrelated* cards sitting closer than the router's `padding`, 16px, apart). On `null`, x6 logs `Unable to execute manhattan algorithm, use orth instead` and silently falls back to `orth`, which is **not** obstacle-aware — the edge is drawn as a straight line through whatever card is in the way. There is no drag-time collision avoidance built into x6 (`interacting.nodeMovable: true` has no collision constraint), so a user dragging two cards close together is the most common real-world trigger.
>
> **Fix (already applied)**: `erLayout.ts` exports a pure `boxesTooClose(a, b, minGap)` helper; `ErDiagramX6.tsx`'s `node:change:position` handler reverts a drag to the last known non-colliding position (tracked in `lastValidPositionsRef`) whenever it would bring the dragged card within `DRAG_MIN_GAP` (24px) of any other card — this keeps every pair of cards far enough apart that the router's obstacle map always has an accessible route, instead of trying to detect/repair a bad path after the fact. If you touch edge routing again, keep this invariant (`DRAG_MIN_GAP` ≥ router `padding`) rather than re-deriving it.

### Pattern: CSS-only edge interaction state (click-to-highlight)

For per-edge interaction feedback (e.g. click-to-highlight with a "flowing dashes" animation), prefer driving it through `edge.attr('line', {...})` + a CSS `@keyframes` string rendered in the component's own JSX (`<style>{EDGE_FLOW_ANIMATION_CSS}</style>`) over a `requestAnimationFrame` loop — it's cheaper and the animation is scoped to the component's lifecycle (mounts/unmounts with it, no manual `document.head` append/cleanup). Track single-selection state in a `useRef<string | null>` (not React state — avoids re-rendering the whole graph on every click) and extract the "which edge should now be selected" transition into a pure function (see `nextSelectedEdgeId` next to `boxesTooClose`) so it's unit-testable without a real x6 `Graph`.

> **Gotcha**: `graph.clearCells()` (called on every content re-parse to rebuild nodes/edges) destroys the currently-selected edge's cell. Any ref tracking "selected edge id" must be reset to `null` at the same point, or a stale id can silently no-op against a cell that no longer exists.

> **Gotcha — jsdom can't render a real x6 `Graph`**: `@antv/x6`'s `NodeView`/`EdgeView` call real SVG APIs (`getScreenCTM`, `createSVGMatrix`, `getBBox`) that jsdom does not implement (`TypeError: svgDocument.createSVGMatrix is not a function`). Don't write vitest tests that mount an actual `Graph` for this file — extract any logic worth testing into pure functions (`boxesTooClose`, `nextSelectedEdgeId`) and unit-test those directly; verify actual rendering/interaction by opening a `.dbml` file in the running app.

### Layout: d3-force, static SVG

`erLayout.ts` runs `forceSimulation` synchronously (`for (i<ticks) sim.tick()`) to convergence — NOT animated on each tick. This gives a stable static layout (no React re-render churn) and deterministic output (grid start positions, since d3-force has no built-in seed). Tables are nodes (`forceCollide` keyed on estimated card size), refs are links. The SVG renders table cards (header + field rows with PK/NN/UQ/AI marks) and bezier relationship lines with cardinality badges (`1` / `∞`) at both endpoints. Theme adapts automatically via CSS variables (`--bg`/`--surf`/`--brd`/`--t1`/`--t2`/`--t3`/`--acc`) — no JS theme switching.

### Out of scope (explicit MVP boundary)

- Interactive drag/zoom/pan (static layout only)
- `TableGroup` / `StickyNote` / `Enum` dedicated visualization
- DBML → SQL DDL generation; reverse engineering from a live database
- Precise DBML Lezer grammar (SQL fallback is accepted)

---

## Tiptap Rich Text Editor (`.richtext`)

Rich text lives in the `extensions/rich-text` extension. `.richtext` files are
tiptap/ProseMirror WYSIWYG documents stored as **tiptap native JSON**
(`JSON.stringify(editor.getJSON())` on disk). The provider has a single
`component` mode, so no mode switch shows, and it is physically isolated from
Markdown (CodeMirror) — a `.md` file never routes here. Persistence is owned
by Folyn's editor store (`onChange` → `updateTabContent` → autosave →
`vault.writeFile`); tiptap's own `storageManager` is not wired.

```typescript
// extensions/rich-text/src/index.tsx
const provider: FileTypeProvider = {
  id: 'rich-text',
  extensions: ['richtext'],
  label: { zh: '富文本', en: 'Rich Text', /* … */ },
  needsFileContent: true,
  defaultMode: 'edit',
  modes: [{ id: 'edit', kind: 'component', component: RichTextEditor }],
};
```

New files: the manifest's `contributes.fileTemplates` gives the starter
document; the provider's `label` names the type in the file tree's 新建 menu.

### Disk format & serialize/deserialize (identity)

```ts
// richTextContent.ts
export function deserializeToContent(raw: string): JSONContent | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    const json = JSON.parse(raw);
    return json && typeof json === 'object' ? (json as JSONContent) : undefined;
  } catch { return undefined; }
}
export function serializeToDisk(json: JSONContent): string { return JSON.stringify(json); }
export function emptyDoc(): JSONContent { return { type: 'doc', content: [{ type: 'paragraph' }] }; }
```

Serialize/deserialize are identity at the JSON layer — split out as pure functions so the round-trip and the anti-loop predicate are unit-testable without a live prosemirror view (jsdom can't host one — same ceiling as the DBML `ErDiagramX6`; see below). The empty-doc fallback keeps `setContent` from choking on a blank file.

### Anti-write-back-loop guard (drawio `loadedXml`+`loadedXmlRef`, adapted to JSON)

Naively passing the doc back into the editor on every `onChange` round-trip would loop: user edits → `onUpdate` → `onChange(json)` → `updateTabContent` → `content` prop changes → reload → clobber cursor + undo history. The fix is the drawio pattern: a ref tracking "what we last handed to the editor".

```tsx
// RichTextEditor.tsx
const loadedContentRef = useRef(content);
const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

const editor = useEditor({
  content: deserializeToContent(content) ?? emptyDoc(),
  onUpdate: ({ editor }) => {
    // User edit: update ref ONLY (no setLoadedContent). When our own onChange
    // flows back via updateTabContent → content prop, the effect below sees
    // content === loadedContentRef.current → no reload.
    const json = serializeToDisk(editor.getJSON());
    loadedContentRef.current = json;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => onChangeRef.current(json), 500);
  },
});

// External content change (AI apply/reject-revert, file watcher): apply in
// place WITHOUT remounting. emitUpdate:false breaks the loop.
useEffect(() => {
  if (!editor) return;
  if (!shouldApplyExternalContent(content, loadedContentRef)) return;
  if (saveTimerRef.current) clearTimeout(saveTimerRef.current); // race guard
  const parsed = deserializeToContent(content) ?? emptyDoc();
  editor.commands.setContent(parsed, { emitUpdate: false });
  loadedContentRef.current = content;
}, [content, editor]);
```

**Why in-place `setContent` not remount (vs excalidraw/drawio)**: a remount destroys tiptap cursor + undo history on every external change. The `RichTextEditor` `key` is `${tabId}-${externalContentVersion}` (WorkArea); `updateTabContent` (used by AI reject-revert) deliberately does NOT bump `externalContentVersion`, so the effect above fires and applies in place. The accept path bumps the version and remounts — also fine (fresh mount initializes the ref from `content`, effect no-ops).

**Key-order normalization (`stableStringify`)**: the anti-loop predicate compares two JSON docs structurally, NOT byte-for-byte. An AI's Write tool may emit keys in a different order than tiptap's `getJSON`, which would otherwise false-trigger a reload (clobbering cursor + undo history on the user's own save flowing back). `shouldApplyExternalContent` normalizes both sides via `stableStringify` (keys sorted at every level) before comparing; whitespace/key-order-only diffs return `false`.

**Race guard**: an external content change arriving while the user's 500ms autosave debounce is pending must clear `saveTimerRef` BEFORE `setContent`, or the stale timer fires `onChange(staleJson)` after the iframe-less editor reloaded with the new content — overwriting the AI's change on disk (the drawio `ponytail:` ceiling, avoided here).

**AI routing**: having no `shell-editor` mode makes the file-change applier apply AI changes directly (see "AI File-Change Routing for Custom Editors"); no per-type code. Non-CodeMirror editors have no accept/reject diff UI; AI changes auto-apply (users undo in-editor). A per-type diff UI is the upgrade path.

### Image vault-asset persistence

Pasted/dropped image **files** are written to the vault under the configured `imagePath` (`useVaultConfigStore.imagePath`, default `assets/images/`), **hash-named** (SHA-1 of bytes) for dedup. The Image node's `src` attribute stores the **vault-relative path** (`assets/images/<sha1>.<ext>`) so the doc is portable across vault-root moves; an external image **URL** (http link) is stored verbatim (no vault write).

The persistence path mirrors `utils/imageUploader.ts`'s `LocalFileStrategy`: resolve the vault root (`resolveBasePath` — handles `~`/`$HOME`), `join(root, relPath)` → absolute, `@tauri-apps/plugin-fs` `mkdir({recursive})` + `writeFile(abs, bytes)`. It writes raw bytes directly (no base64/canvas round-trip) so non-raster formats (GIF/SVG) survive intact. The file tree refreshes via the existing fs watcher.

```ts
// RichTextImage.tsx — exports the pure path resolver + the persist helper
export function resolveVaultRelativePath(src: string, resolvedVaultRoot: string): string {
  if (!src) return '';
  if (isExternalPath(src)) return src;            // absolute / ~/ / $HOME
  if (isLoadableUrlScheme(src)) return src;      // http(s)/data/asset/tauri/blob
  if (!resolvedVaultRoot) return src;             // can't resolve; raw src (won't load, no crash)
  return `${resolvedVaultRoot.replace(/\/+$/, '')}/${src.replace(/^\.\//, '').replace(/^\/+/, '')}`;
}
// NodeView: URL-scheme srcs render directly; only filesystem paths hit convertFileSrc.
if (isLoadableUrlScheme(src)) return src;
const abs = resolveVaultRelativePath(src, resolvedRoot);
return isTauri() ? convertFileSrc(abs) : abs;
```

**Render-time src resolution**: the `src` persisted in JSON is vault-relative, but the editor's `<img>` needs a loadable URL. A React **NodeView** (`ReactNodeViewRenderer`) resolves vault-relative `src` → absolute path → `convertFileSrc(absPath)` (`asset://` URL) — the SAME mechanism `MarkdownPreview`'s `VaultImage` uses for `![](pic.png)`. The NodeView reads `useVaultStore.currentVault.basePath` reactively and resolves `~`/`$HOME` async via `resolveBasePath` (state); `convertFileSrc` is Tauri-only. A `renderHTML` closure can't reactively re-resolve on a vault switch (no re-render trigger), so the NodeView is required.

> **Gotcha — `convertFileSrc` must NOT be applied to URL-scheme srcs**: a bare image-URL paste stores `https://example.com/x.png` verbatim in `src`. `convertFileSrc` is a filesystem-path → `asset://` translator; calling it on an http URL mangles it into `asset://localhost/https%3A%2F%2F...` and the image breaks. The NodeView short-circuits URL schemes (`http`/`https`/`data`/`asset`/`tauri`/`blob`) via the pure `isLoadableUrlScheme(src)` helper (in `richTextContent.ts`, unit-tested) and returns the src directly — only vault-relative `assets/...` and absolute filesystem paths go through `convertFileSrc`. This mirrors MarkdownPreview's `VaultImage` (`src.startsWith('http') || src.startsWith('data:')` → render as-is).

**Paste/drop plugin**: a ProseMirror plugin (`addProseMirrorPlugins` — NOTE: tiptap v3 renamed v2's `addProsePlugins` to `addProseMirrorPlugins`) wires `handlePaste`/`handleDrop`: scans `clipboardData.items`/`dataTransfer.files` for `image/*`, persists each, and inserts an Image node via `view.dispatch(tr.insert(pos, schema.nodes.image.create({src})))`. `handleDrop` resolves the drop position via `view.posAtCoords({left, top})`. A bare image-URL paste (regex-matched `https?://.../<ext>`) inserts an Image node with the URL verbatim.

**File-picker insert**: the toolbar "Insert image" button uses `@tauri-apps/plugin-dialog` `open({ filters })` + `@tauri-apps/plugin-fs` `readFile`, then the shared `persistImageBytes`.

**Phase 2/3 attrs (drag-resize / alignment / caption)**: the Image node carries optional `width` (px, persisted on drag-resize pointer-up — one transaction = one undo step), `dataAlign` (`'left'|'center'|'right'`, Tailwind margin utility on the figure), and `caption` (string attr; commit-on-blur = one undo step per edit session, NOT per keystroke). Captioned or aligned images serialize as `<figure data-align><img><figcaption>`, captionless unaligned images stay bare `<img>` (backward compatible with existing docs). The `renderHTML` decision is split into the pure `figureHTML(attrs)` helper in `richTextContent.ts` (jsdom-testable). An inline floating toolbar (delete / align L-C-R / caption toggle / download) renders inside the NodeView when the node is selected; mutating buttons are gated on `editor.isEditable`, download stays available in read-only. Grips expose `role="slider"` + Arrow L/R keyboard step (`IMAGE_KBD_STEP`).

> **Gotcha — `crypto.subtle.digest` TS typing**: the TS lib types `BufferSource` as `ArrayBufferView<ArrayBuffer>`; `Uint8Array<ArrayBufferLike>` (SharedArrayBuffer-bearing) doesn't satisfy. Copy the digest input into a fresh `ArrayBuffer` (`new ArrayBuffer(byteLength); new Uint8Array(ab).set(bytes)`) rather than a type-unsafe cast — negligible per-image cost.

> **Gotcha — `addProsePlugins` renamed**: tiptap v3 removed v2's `addProsePlugins`; the method is `addProseMirrorPlugins` (see `@tiptap/extensions` `CharacterCount`/`Dropcursor`). Using the v2 name silently no-ops (plugins never register) — the paste/drop handler just doesn't fire.

### Table extension

`@tiptap/extension-table` ships a `TableKit` (bundles Table + TableRow + TableCell + TableHeader). Configure `{ table: { allowTableNodeSelection: true } }` (note the nested `table:` — `TableKitOptions` is `{ table, tableCell, tableHeader, tableRow }`, NOT flat). Toolbar buttons: a always-visible "Insert table" (`insertTable({ rows: 2, cols: 2, withHeaderRow: true })`) + a small cell-context set (add/del col/row, toggle header row, delete table) shown only when `editor.isActive('table')`. Table styling via `[&_.ProseMirror_table]` Tailwind arbitrary selectors (borders, `border-collapse`, cell padding, header `bg-surf2`).

### Markdown source smart-paste (convert or keep raw)

Pasting **plain-text-only** clipboard content (no `text/html` — e.g. text copied
from a markdown/code editor, which never writes HTML) that looks like Markdown
source prompts the user: convert it to rich text or keep the raw markdown
(`MarkdownConvertDialog`, mirrors `TableConvertDialog` including Enter=convert,
Esc=keep-raw, a "remember" checkbox reset on every open). File layout in
`extensions/rich-text/src/`: `markdownPasteDetect.ts` (scoring heuristic),
`markdownToTiptap.ts` (whole-document mdast→JSONContent converter),
`markdownPaste.ts` (extension + `onMarkdownPaste` host hook),
`dialogs/MarkdownConvertDialog.tsx`.

**Paste priority chain** (registration order in `getRichTextExtensions`;
same-priority PM plugins run in registration order, `false` falls through to
the next): `RichTextImage` (image files) → `MarkdownTablePaste` (pure markdown
/TSV/CSV table → silent convert, no prompt) → `MarkdownPaste` (this flow). A
pure markdown-table clipboard never reaches `MarkdownPaste` (the detector also
deliberately stays quiet on pipe tables), and a mixed document containing a
table converts as one document (tables delegate to `markdownTableToTiptap`
cell builders via the shared `makeCell`/`mdastInlineToTiptap` exports of
`markdownTable.ts` — ONE inline mapping, no drift between the flows).

**Three-state protocol** (mirrors `onTablePaste`): the host returns
`'ask' | 'convert' | 'text'` from `onMarkdownPaste`; the mode is persisted
under the extension storage key `markdownPasteMode` — a SEPARATE key from the
table flow's `tablePasteMode`, loaded async into a state mirror + ref (same
three-part pattern as the table flow in `RichTextEditor.tsx`). Dispatch has a
**single site**: on remembered `'convert'` the EXTENSION inserts the converted
blocks itself; the host merely reports its mode and dispatches only on dialog
resolve. (The table flow now follows the same single-dispatch-site contract —
host reports the mode, the extension is the dispatch site on remembered
`'convert'`; its former host+extension double dispatch was a real
double-insert, fixed when this markdown flow's review caught it.)

**Bypasses** (all checked BEFORE the host hook fires, so a bypassed paste
never opens a dialog): shift-paste (`view.input.shiftKey` — the exact flag
prosemirror-view's own `editHandlers.paste` reads for plain-text paste;
ClipboardEvent carries no modifier props in the DOM spec, hence a guarded
structural cast), code-block selection (`$from.parent.type.spec.code` —
PM's own check), `text/html` present, detection miss.

**Detection heuristic** (`markdownPasteDetect.ts`, pure): any ONE block-level
signal (ATX heading, code fence, list marker, task list, blockquote, setext
underline, thematic break, frontmatter fence) OR ≥2 inline signals
(`**bold**` / `_em_` / `` `code` `` / `[t](url)`; code spans are blanked before
counting so emphasis inside them doesn't double-count). Anchored at
line-start with ≤3 leading spaces — stray `*`, mid-sentence `#`, `3.14`,
`snake_case` stay prose (false positives hijack ordinary pastes into a
dialog). The whole text is scanned, not just the first line.

**Converter** (`markdownToTiptap.ts`, pure, remark-parse+gfm+math): headings,
paragraph+inline marks, lists/task lists, code blocks (lowlight, `language`
attr, null = auto), blockquotes, hr, tables (via `makeCell`), images (Image
is a BLOCK node here — paragraphs split around images; images in headings
degrade to alt text), `inlineMath`/`blockMath` (attrs `{ latex }`, remark-math
v6 `value` → latex). listItem/taskItem content is `paragraph block*`, so an
item opening with another block gets `ensureParagraphFirst` prepended.
Unknown/unmapped constructs (container directives, raw HTML) flatten to
paragraph text — never dropped. Frontmatter is stripped before parse
(`stripYamlFrontmatter`; remark has no frontmatter support — unstripped `---`
misparses as thematic break + setext heading). Output is asserted
schema-valid in tests via `getSchema(...).nodeFromJSON + node.check()` (a
violation would make tiptap's `insertContent` silently drop content).

**Keep-raw must insert text VERBATIM**: `insertContent(<string>)` routes the
string through tiptap's DOMParser — markdown source carrying inline HTML
(`<br>`, `<b>x</b>`, `<img …>`) would be mangled into hardBreak/bold/Image
nodes. The keep-raw arm and the convert-failure fallback use
`insertRawMarkdownText` — `insertContent({ type: 'text', text })`, which takes
tiptap's `isOnlyTextContent` fast path (`tr.insertText`) and lands the string
literally. (The table flow's keep-raw arm still inserts the raw string —
latent same issue, table text rarely contains HTML; fix if it bites.)

`markdownPasteMode` has no reset UI once remembered (same as the table flow).

### Link modal (no `window.prompt`)

The link button uses a small inline React modal (local `useState` + a URL input + OK/Cancel), NOT `window.prompt` — userscripts can intercept `window.prompt` and the codebase avoids it (see `PetSettings.tsx`). Tauri-only bits (file picker, fs read) are gated on `isTauri()`.

### jsdom ceiling

`@tiptap/react`'s `useEditor` mounts a real prosemirror `EditorView` which calls DOM/selection APIs jsdom doesn't implement (same ceiling as `@antv/x6` in the DBML section). Don't write vitest tests that mount an actual editor — extract testable logic into pure functions (`richTextContent.ts`: `serializeToDisk`/`deserializeToContent`/`shouldApplyExternalContent`/`resolveVaultRelativePath`/`emptyDoc`) and unit-test those; verify actual editing/paste/drop/render by opening a `.rt` file in the running app.

### Bundle

tiptap is tree-shakeable per-extension; `@tiptap/starter-kit` + `extension-task-list/item` + `extension-table` family + `extension-image` are direct deps. `@dbml/core`'s 15MB chunk still dominates the bundle; tiptap additions are negligible by comparison, so no `React.lazy` is wired yet (upgrade path: `React.lazy(() => import('./RichTextEditor'))` + Suspense if first-paint regresses).

Reference: `extensions/rich-text/src/RichTextEditor.tsx`, `RichTextToolbar.tsx`, `RichTextImage.tsx`, `RichTextMathModal.tsx`, `richTextContent.ts`, `markdownTable.ts`, `markdownTablePaste.ts`, `markdownPaste.ts` (see “Markdown source smart-paste” above), `index.tsx` (provider+`getRichTextExtensions`); `apps/desktop/src/utils/imageUploader.ts` (LocalFileStrategy precedent), `apps/desktop/src/components/file-types/markdown/MarkdownPreview.tsx` (`VaultImage` + `convertFileSrc`), `apps/desktop/src/components/file-types/previewPath.ts` (`resolveAssetBase`), `apps/desktop/src/store/vaultConfigStore.ts` (`imagePath`).

### Out of scope (explicit MVP boundary)

- Markdown ↔ rich-text conversion / import-export — EXCEPT the paste-direction smart prompt: pasting plain-text-only markdown source into a `.rt` file offers convert-or-keep-raw (see “Markdown source smart-paste” above). Rich-text → markdown export (`.rt` → `.md`), and md import beyond paste, remain out of scope.
- Collaboration / multi-user / real-time sync.
- Image cropping/recompression (only original bytes persisted).
- Color/highlight/Mention/Timeline beyond Tier 1+2+3+Image+Table.
- Per-type accept/reject diff UI for AI changes (auto-apply; users undo in-editor).
- tiptap offline bundling (no online dependency — unlike drawio's embed CDN).

## JSON Viewer (CodeMirror source + diff editors)

The JSON viewer's CodeMirror instances — `Json5CodeMirror.tsx` (source tab) and `DiffPane.tsx`'s two merge editors — share editor extensions from `components/file-types/json/editor/extensions/` (`jsonIndentMarkers`, `json5Linter`, `jsonAutocomplete`, `errorInlineWidget`); a shared extension is added THERE, never re-imported from `@replit/codemirror-indentation-markers` (or any other lib) at the call site.

### Themed CM colors: `var(--cm-*)` + the indent-marker cascade trap

**What**: the viewer's indent guides use the shared `jsonIndentMarkers` extension, which passes `var(--cm-indent)` / `var(--cm-indent-active)` into `@replit/codemirror-indentation-markers`' `colors` option. The vars resolve against `[data-theme]` (tokens declared in `index.css` next to the `--cm-*` code-highlight tokens) — the same mechanism `folynHighlightStyle`'s `var(--cm-*)` tokens use. The library's own defaults are near-invisible on a light background (`#F0F1F2` on white), which is why the JSON viewer pins themed values instead.

**Palette contract**: the code-highlight `--cm-*` values are the VS Code Dark+ (dark) / Light+ (light) palettes, pinned per token by `highlightStyle.test.ts`. `--cm-punct` (dark `#8c8c8c`, light `#707070`) is a custom soft foreground — VS Code leaves punctuation at fg — and `folynHighlightStyle` maps `t.punctuation` to it, which covers the `brace`/`squareBracket`/`paren`/`separator`/`angleBracket` child tags (HTML angle brackets and JS/CSS braces pick up the soft gray too, in every `folynHighlighting` consumer). Markdown syntax markers are `processingInstruction` tags and match through their `meta` parent onto the `--cm-meta` entry — NOT punctuation — so the global punctuation entry leaves them unchanged, but swapping `--cm-meta` recolors markdown source markers. `mathTokenTheme` follows `--cm-string` on purpose; `--cm-indent*` / `--cm-math-bg` are outside the palette swap.

**Gotcha (cascade shadowing)**: the library's `indentTheme` is an `EditorView.baseTheme` — it declares `--indent-marker-bg-color` / `--indent-marker-active-bg-color` ON `.cm-editor` (via generated `&light`/`&dark` classes), and the line-level `.cm-indent-markers` gradient consumes them through `var()` inheritance. Any rule that declares the SAME custom property directly on `.cm-indent-markers` (or a descendant) beats inheritance and silently shadows the editor-level value. The shell editor's dark-mode dimming rule is exactly such a rule — it MUST stay scoped `[data-theme="dark"] .cm-wrapper .cm-indent-markers` (only the shell editor, `EditorView.tsx`, sits under `.cm-wrapper`; the JSON viewer's hosts use `json5-cm-host`). Un-scoped, it clobbers the JSON viewer's var-based markers in dark mode.

**Theme resolution**: both `Json5CodeMirror` and `DiffPane` drive their theme compartments (base/dark backgrounds) from `useResolvedTheme()` (`@/hooks/useTheme`) — manual light/dark switches and system-mode OS changes both reconfigure the compartment in place. This is load-bearing: the syntax/indent CSS vars follow `[data-theme]`, so a matchMedia-only compartment desyncs on manual switches (background follows the OS while colors follow the store). `Json5CodeMirror` was migrated off matchMedia for exactly that desync; do not reintroduce one.

**Tests**: theme-swap coverage drives the shared `useAppearanceStore` directly (`setState({ theme })`, bypassing the action's DOM side effects) and resets to `'light'` in `afterEach`; the observable is the `.cm-editor` class list flipping when the dark compartment activates. Config pinning (`jsonIndentMarkerColors`) is a pure unit test — no EditorView mount needed.

Reference: `apps/desktop/src/components/file-types/json/editor/Json5CodeMirror.tsx`, `apps/desktop/src/components/file-types/json/components/DiffPane.tsx`, `apps/desktop/src/components/file-types/json/editor/extensions/indentMarkers.ts`, `apps/desktop/src/index.css` (`--cm-*` VS Code palette + `--cm-indent*` tokens; `.cm-wrapper .cm-indent-markers` dark override), `apps/desktop/src/hooks/useTheme.ts`, `apps/desktop/src/editor/highlightStyle.ts` (the `var(--cm-*)` mapping + `t.punctuation` entry), `apps/desktop/src/editor/highlightStyle.test.ts` (mapping + palette contract).

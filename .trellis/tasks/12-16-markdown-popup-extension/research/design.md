# Markdown popup extension — design notes

## Context

* User request: "实现一个markdown弹窗扩展吧"; clarified shape = **Markdown 预览工具弹窗**
  (paste/type Markdown → live preview → insert into current doc or save as note).
* User chose "两种都要" for 另存为笔记: system save dialog **and** save into current Vault
  (the latter needs a new host RPC).
* Existing extension repo: `~/project/folyn-extensions` (separate git repo).
  `extensions/json-format` is the closest template: sandbox tool window, plain DOM, IIFE bundle,
  vitest + jsdom tests, manifest validator bundled from SDK, package script.
  `extensions/subscriptions` already depends on `marked@16.4.2`, `dompurify@^3.3.0`,
  `highlight.js@11.11.1` — reuse these versions and the highlight language setup in
  `extensions/subscriptions/src/code-blocks.ts`.
* Current Folyn main repo has dirty unrelated changes (drag/drop etc.). Do not touch them.

## Host RPC contract

Both methods go through `dispatchExtensionRpc` in
`apps/desktop/src/services/extension-host/rpcBridge.ts` (served to the tool panel via
`POST rpc` from `toolWindowRpcListener.ts`).

### `vault:create-note`

Permission: `permissions.vault.write === true` (field already exists in SDK type).

Params: `{ path: string; content: string }`

Semantics:

1. Reject if `path` is not a string, `content` is not a string, or permission missing.
2. Path validation (host is authoritative):
   * non-empty, no leading `/`, no `\`, no `:`, no `\0`
   * split on `/`: every segment must be non-empty, not `.` or `..`
   * last segment must end with `.md` (case-insensitive)
   * (extension also validates/normalizes, but host must not trust it)
3. Active vault:
   * `useVaultStore.getState()`; reject while `isLoading`, when `currentVault` is null, or
     `providerType` is not `'tauri' | 'github'` (same rule as `vaultSessionCapability.ts`).
   * capture `vault.id` and `resolveBasePath(vault.basePath)` at start; strip trailing slashes.
   * follow the session pattern: work in flight acts on the vault it started in; only refresh
     the file tree if the same vault is still active.
4. Collision-free atomic create using existing Rust command:
   * `invoke('extension_vault_io', { extensionId, root, path, operation: 'exists', content: null })`
   * `invoke('extension_vault_io', { extensionId, root, path, operation: 'createText', content })`
     (Rust `atomic_write(..., exclusive = true)` — hard link, never overwrites; creates parent
     directories and rejects symlinks. Rust `authorize` also enforces `vault.write`.)
   * If the original name exists, try `<stem> 2.md`, `<stem> 3.md`, …, max 1000 attempts.
     On a createText error, re-check `exists`; if it now exists, continue with the next
     candidate; otherwise throw the original error.
5. After success: `void useVaultStore.getState().refreshFileTree()` when still active; return
   `{ path: finalRelativePath }` (forward slashes). Failures throw human-readable messages.

Suggested helper module for testable pure logic (or exported from an adjacent file):
`validateVaultNotePath(path: string): string`, `nextNotePath(path: string, attempt: number): string`
(attempt 0 = original, 1 = ` 2`, 2 = ` 3`, …). Add unit tests covering traversal/absolute/
backslash/colon/non-.md and candidate naming. `hasPermission(manifest, 'vault:write')` should
be true only with `permissions.vault.write === true`.

Note: `vault:insert-content` already exists and appends `'\n' + content` to the active tab;
do not change it. It requires an active tab.

### `window:open-external`

Permission: `permissions.window === true` (already granted to tool extensions).

Params: `{ url: string }`

* Validate with the same policy as `uiCapability.ts::openExternal`: parse URL; protocol must be
  `http:` or `https:`; reject username/password.
* `const { openUrl } = await import('@tauri-apps/plugin-opener'); await openUrl(parsed.href);`
* Return `{ ok: true }`.

### Docs

* `packages/extension-sdk/docs/extension-development.md` and `.zh.md`: add rows to BOTH RPC
  tables (the summary table near the top and the reference table near the bottom):
  `vault:create-note` `{ path, content }` `vault.write: true` `{ path }`,
  `window:open-external` `{ url }` `window: true` `{ ok: true }`.
* `packages/extension-sdk/docs/extension-sdk-reference.md`: permission table `vault` should
  mention `write?: boolean` + `readBinary`, and note the sandbox RPC if appropriate.
* Keep docs in English; no unrelated rewrites.

## Extension package (`~/project/folyn-extensions/extensions/markdown-preview/`)

Follow `extensions/json-format` conventions:

* `manifest.json` — id `markdown-preview`, name `Markdown`, version `0.1.0`, author `yiminlin`,
  folyn `>=0.1.0`, tier `sandbox`, main `index.js`, html `index.html`, icon inline SVG,
  description in Chinese. Permissions as in prd. `contributes.tools[]`: id `preview`,
  title `Markdown`, window true, entry `index.html`. `window: true` also enables
  `window:lower-for-picker`/`window:restore-level` if an open-file picker is ever added
  (not in MVP).
* `build.mjs` — esbuild IIFE bundle `src/index.ts` → `dist/index.js` (with `marked`,
  `dompurify`, `highlight.js` bundled); copy `src/index.html` → `dist/index.html`; validate
  manifest (copy `scripts/manifest-validator.mjs` + header from json-format) and write
  `dist/manifest.json`. Root `index.html` redirect to `./dist/index.html` like json-format
  (optional but helpful for installing from repo root).
* `src/index.ts` — mount `createMarkdownTool(root, { rpc, copy, save, saveToVault, openExternal, ... })`
  wiring `toolRpc` and host RPCs; download fallback for save-as when RPC bridge is absent.
* `src/tool/rpc.ts` — relative `fetch('rpc')` bridge (copy pattern from json-format/paste-history;
  Windows uses `http://folyn-extension.localhost`).
* `src/core/markdown.ts` — pure renderer/helpers:
  * `renderMarkdown(source: string): string` — `marked.parse(source, { async: false, gfm: true })`,
    highlight fenced code with `highlight.js/lib/core` + same 16 languages and alias map as
    subscriptions `code-blocks.ts`, then `DOMPurify.sanitize` with a conservative config
    (forbid `style`, `form`, `iframe`, `object`, `embed`, `svg`, `link`, `meta`, `base`,
    event attrs; allow basic HTML; keep task-list checkboxes with `disabled` if marked emits
    them; add `target="_blank" rel="noopener noreferrer"` to links for non-host fallback).
  * `deriveNoteFileName(source: string, now?: Date): string` — first ATX H1 (`# 标题`) else
    first non-empty line stripped of simple markdown punctuation; sanitize `[\\/:*?"<>|]` and
    control chars; trim; cap length; fallback `未命名-YYYYMMDD-HHmmss.md`; always add `.md`.
  * `prepareNotePath(raw: string): { ok: true; path: string } | { ok: false; error: string }`
    — trim, convert `\` to `/`, strip leading `./` and `/`, collapse `//`, append `.md` if
    missing, reject `.`/`..`/empty segments/colon, return final relative path.
  * Any other pure helpers (char count, truncation limit).
  * Unit tests for all above, including XSS (`<script>`, `<img onerror>`, `javascript:`),
    tables, task lists, code highlight classes, title derivation, path cases.
* `src/tool/app.ts` — DOM UI (no React):
  * Shell, theme palette copied/adapted from json-format (light/dark tokens).
  * Header: brand, segmented view modes 编辑/分栏/预览, action buttons.
  * Two-pane layout with textarea editor + preview + draggable divider (persist ratio/mode
    in memory or localStorage; content never persisted). Responsive fallback to single pane
    when narrow.
  * Live preview debounce (~110ms); `renderMarkdown` output into preview with `innerHTML`
    (safe after DOMPurify). Empty state.
  * Toolbar actions:
    * 读剪贴板: `rpc('clipboard:read')`; sets editor content; toast on empty/error.
    * 复制: `copy(text)` (host `clipboard:write` with `navigator.clipboard` fallback).
    * 插入当前文档: `rpc('vault:insert-content', { content })`; toast success / show error
      ("没有活动文档" etc.). Disabled when empty.
    * 保存到 Vault: opens inline panel with path input prefilled by `deriveNoteFileName`;
      on confirm `rpc('vault:create-note', { path, content })` → toast `已保存到 <path>`;
      show error in the panel and keep it open; Enter submits, Esc closes.
    * 另存为 .md: `save(text)` (host dialog:save); toast only on error maybe.
    * 清空: two-click confirm (2.5s), clears editor/preview.
  * Clipboard read button title/shortcut; shortcuts ⌘/Ctrl+S = save-as, ⌘/Ctrl+Enter = insert.
    Ignore shortcuts when save panel input focused (Enter/Esc handled there).
  * Theme: HTML seeds `prefers-color-scheme`; `env:get` at start; poll every 3s (catch errors).
  * No `window.confirm/alert` (sandbox blocks modal APIs); use inline UI.
  * Link click delegation on preview: prevent default for `<a href>`, then call `openExternal`
    (which invokes `window:open-external`); show toast on failure. Ignore `#` anchors
    (scroll within preview).
  * Error/toast handling with timers cleaned up on `destroy()`.
  * No content in localStorage; only optional theme/view prefs.
  * `destroy()` removes listeners/timers; tests call it.
* Tests (`test/`): vitest + jsdom config copied from json-format (`vitest.config.ts`,
  `test/setup.ts`, tsconfig strict). UI tests should cover initial state, typing → preview,
  read clipboard, copy, insert success/failure, save-to-vault flow (success + collision path
  returned, error stays open), save-as, clear two-click, theme maybe. Manifest test using
  `validateManifest` from `folyn-extension-sdk`.
* Docs: `README.md` (Chinese, features/limits/how to build/install), `AGENTS.md` concise
  (sandbox tool-window invariants, DOM/no React, RPC list, security, commands).

## Local dependency setup (no network in this environment)

`npm view` fails; `pnpm install --offline` cannot resolve metadata. For local build/test:
create `extensions/markdown-preview/node_modules` symlinks (node_modules is gitignored):

* from `../subscriptions/node_modules`: `marked`, `dompurify`, `highlight.js`
* from `../json-format/node_modules`: `esbuild`, `typescript`, `vitest`, `jsdom`,
  `folyn-extension-sdk`, `@types/node` (create `@types` dir + symlink), and `.bin/*`
  (esbuild, tsc, vitest) if convenient.
* `package.json` still declares normal versions:
  dependencies `marked: "16.4.2"`, `dompurify: "^3.3.0"`, `highlight.js: "11.11.1"`;
  devDependencies `esbuild: "^0.25.0"`, `typescript: "^5.7.0"`, `vitest: "^3.2.0"`,
  `jsdom: "^26.1.0"`, `@types/node: "^22.0.0"`,
  `folyn-extension-sdk: "file:../../../folyn/packages/extension-sdk"`.
* Do NOT commit node_modules and do not hand-write pnpm-lock.yaml.
* Run tests without install: `node node_modules/vitest/vitest.mjs run` (or
  `../json-format/node_modules/.bin/vitest run`); build: `node build.mjs` (esbuild symlink);
  typecheck: `node ../json-format/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`.

## Host verification (targeted only)

* Root AGENTS says: do NOT run whole-project compiles/builds. Only targeted checks:
  `pnpm vitest run apps/desktop/src/services/extension-host/rpcBridge.test.ts` (or the new
  helper test) if feasible; otherwise rely on tests added plus reading. Do not run `pnpm build`,
  `tsc -b`, `cargo check`.
* Avoid touching unrelated dirty files in the main repo and in the extensions repo
  (`curl` deletions, `work-schedule` edits, `json-format`/`terminal-tool` untracked).

## Open risks

* Main repo `vaultStore` mock in `rpcBridge.test.ts` is declared inside a describe block near
  `vault:read-binary`; adding a new describe with `vi.mock` for `@/store/vaultStore` may
  conflict with existing tests. Prefer a separate test file with its own mocks, or pure helper
  tests + permission test. Verify with targeted vitest run.
* `marked` may emit `<input type="checkbox" disabled>` for task lists; DOMPurify config should
  keep them disabled or render via CSS if stripped.
* Links in sandbox preview must not navigate the window; intercept all clicks and route through
  `window:open-external` (or toast on failure).
* `vault:create-note` path collision loop can race; re-check on error as described.
* Tool window may open before main RPC listener attaches (existing paste-history note); RPC
  errors should surface gracefully and actions retryable.

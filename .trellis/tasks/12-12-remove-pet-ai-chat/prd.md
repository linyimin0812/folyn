# Remove the pet panel's AI chat feature

## Goal

Delete the `builtin:ai-chat` tool end to end: its launcher/pinned-tile entry,
its dedicated window host, its session mirror/store, its notification-bubble
jump, its i18n strings, and the ACL grants / Rust-side plumbing that only
existed to serve it.

The MAIN WINDOW's AI panel (`components/ai/AiPanel`, right dock, ⌘-shortcuts)
is a separate feature and stays untouched.

## Scope (code)

- `ExtensionToolApp`: drop `builtin:ai-chat` from the builtin set, the render
  branch and the now-unused import.
- Delete `components/pet/PetChatToolHost.tsx` (realm wiring for the popup) and
  `store/petChatSessions.ts` (main-window host + popup mirror + `~/.folyn/pet-chat`
  storage). Remove `startPetChatSessionsHost()` from `MainWindowChrome`.
- `petHostRouter`: drop the `builtin:ai-chat` open branch and the `chat`
  bubble-target case; drop the now-unused `useAiStore` import.
- `PetBubbleApp`: drop `'chat'` from `PetBubbleTarget['kind']` (no producer
  remains) and refresh its doc comment. `PetInbox` comment likewise.
- Launcher: remove the `builtin:ai-chat` fallback from `petPanelRecents`, its
  glyph branch in `PetPanelToolTile`, and the shipped pin default in
  `petStore` (`pinnedExtensionIds` back to `[]`).
- `petStore.hydrate`: strip a persisted `builtin:ai-chat` pin, because the
  retired id renders to nothing yet would still consume one of the
  `PINNED_EXTENSIONS_MAX` slots (an invisible, un-unpinnable pin).
- i18n: remove the dead `pet:chat.*` block (no consumer since PRD 12-11
  removed the inline chat) and `pet:search.recentsAiChat` from all six locales.
- Capabilities: revert the superseded `dialog:allow-confirm` grant added for
  the popup, and drop the chat-only grants from `pet-panel.json` (shell
  spawn/execute/stdin/kill for the embedded `CliAdapter`, `dialog:allow-confirm`,
  `clipboard-manager:allow-write-text`). Keep the fs grants the search path
  mode still uses (`stat` / `readDir` + scope).
- `aiSessionPersistence`: drop the `isPetPanelWindow()` persist guard — the pet
  panel no longer hosts an AI store, so the realm that the guard protected no
  longer exists.
- Delete `apps/desktop/src/capabilities.test.ts` (its only assertion was the
  revoked grant).
- Spec: remove the extension-tool AI-chat ACL bullet and the pet-panel embedded
  chat ACL section.

## Decisions

1. **User data is not deleted.** Existing `~/.folyn/pet-chat/*.json` files are
   left on disk; nothing reads them once the code is gone. Deleting a user's
   conversation history as a side effect of a feature removal is destructive,
   so it stays a manual step.
2. **Stale pin is stripped on hydrate.** Unlike an uninstalled third-party
   extension (whose id is deliberately kept so reinstalling restores the pin),
   a retired builtin can never come back; keeping the id only steals a slot.
3. **No in-app "feature removed" notice.** The entry point simply disappears.

## Acceptance

- [x] Launcher has no AI chat tile; fresh installs ship no pinned tile
      (`petStore.getInitialState().pinnedExtensionIds === []`); a persisted
      `['builtin:ai-chat']` hydrates to `[]` (unit-tested).
- [x] No code references `builtin:ai-chat` (except the hydrate cleanup),
      `PetChatToolHost`, `petChatSessions`, `pet://pet-chat-*`, `recentsAiChat`,
      or `pet:chat.*`.
- [x] The `chat` target member is gone from `PetBubbleTarget['kind']` and from
      the router's switch — a stale bubble target has no handler path and the
      type no longer accepts it.
- [x] Main-window AI panel / right dock untouched; `AiPanel.smoke`,
      `ChatInput`, `ChatMessageList` tests pass.
- [x] Targeted suite: 13 files / 289 tests pass (pet panel, router, bubble,
      notifier, store, i18n parity, AI panel/shared chat). `aiConfigStore`'s
      two `scriptRuntimes` failures are pre-existing on this working tree and
      unrelated (comment-only diff in that file).
- [ ] Manual smoke after the next app build: no AI tile, no stale pin slot,
      translation/inbox popups unchanged. The JS-only removal needs no Rust
      rebuild, but the `pet-panel.json` grant shrink takes effect on the next
      Tauri build.

## Files removed

- `apps/desktop/src/components/pet/PetChatToolHost.tsx`
- `apps/desktop/src/store/petChatSessions.ts`
- `apps/desktop/src/capabilities.test.ts` (superseded ACL regression test)


## Out of scope

- The main-window AI panel / right dock (kept).
- Bubble-template AI agent (kept — different feature).
- Deleting `~/.folyn/pet-chat` files.

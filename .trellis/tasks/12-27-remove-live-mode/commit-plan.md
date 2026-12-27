# Proposed commit

`refactor(editor): remove Markdown Live editing mode`

Include the following files. Existing Agent management changes remain
outside this commit. The working tree and staging area are currently
unchanged by this plan.

- `.trellis/spec/desktop/frontend/file-type-editors.md`
- `.trellis/spec/desktop/frontend/markdown-rendering.md`
- `apps/desktop/src/components/file-types/markdown/FindBar.tsx`
- `apps/desktop/src/components/file-types/markdown/TableFocusWrap.tsx`
- `apps/desktop/src/components/file-types/markdown/index.ts`
- `apps/desktop/src/components/file-types/markdown/openMode.ts`
- `apps/desktop/src/components/file-types/markdown/usePreviewZoom.test.ts`
- `apps/desktop/src/components/file-types/markdown/usePreviewZoom.ts`
- `apps/desktop/src/components/file-types/modeAvailability.test.ts`
- `apps/desktop/src/components/file-types/modeAvailability.ts`
- `apps/desktop/src/components/file-types/registry.ts`
- `apps/desktop/src/components/shell/Topbar.test.tsx`
- `apps/desktop/src/components/shell/Topbar.tsx`
- `apps/desktop/src/components/shell/viewModeIcons.tsx`
- `apps/desktop/src/components/sidebar/SidebarActions.confirmNewItem.test.tsx`
- `apps/desktop/src/components/sidebar/SidebarActions.tsx`
- `apps/desktop/src/components/work-area/EditorPane.fullscreen.test.tsx`
- `apps/desktop/src/components/work-area/EditorPane.tsx`
- `apps/desktop/src/components/work-area/OutlineSidebar.tsx`
- `apps/desktop/src/components/work-area/PresentationOverlay.tsx`
- `apps/desktop/src/components/work-area/PreviewPane.tsx`
- `apps/desktop/src/components/work-area/VersionHistoryContentView.tsx`
- `apps/desktop/src/components/work-area/WorkArea.find.test.tsx`
- `apps/desktop/src/components/work-area/WorkArea.tsx`
- `apps/desktop/src/components/work-area/exampleDoc.test.ts`
- `apps/desktop/src/components/work-area/exampleDoc.ts`
- `apps/desktop/src/components/work-area/markdownTools.tsx`
- `apps/desktop/src/components/work-area/markdownViewAnchor.test.ts`
- `apps/desktop/src/components/work-area/usePresentationPetHide.ts`
- `apps/desktop/src/editor/EditorView.markdownLive.test.tsx`
- `apps/desktop/src/editor/EditorView.tsx`
- `apps/desktop/src/editor/extensions/InlineDiffExtension.ts`
- `apps/desktop/src/editor/extensions/MarkdownLiveBlocksExtension.test.ts`
- `apps/desktop/src/editor/extensions/MarkdownLiveBlocksExtension.ts`
- `apps/desktop/src/editor/extensions/MarkdownLivePreviewExtension.test.ts`
- `apps/desktop/src/editor/extensions/MarkdownLivePreviewExtension.ts`
- `apps/desktop/src/editor/extensions/MarkdownLiveTableExtension.test.ts`
- `apps/desktop/src/editor/extensions/MarkdownLiveTableExtension.ts`
- `apps/desktop/src/editor/extensions/markdownLiveContainers.test.ts`
- `apps/desktop/src/editor/extensions/markdownLiveContainers.ts`
- `apps/desktop/src/editor/extensions/markdownLiveSource.ts`
- `apps/desktop/src/editor/extensions/markdownLiveSourceReveal.test.ts`
- `apps/desktop/src/editor/extensions/markdownLiveSourceReveal.ts`
- `apps/desktop/src/editor/extensions/markdownLiveTableModel.ts`
- `apps/desktop/src/i18n/locales/de/editor.json`
- `apps/desktop/src/i18n/locales/de/topbar.json`
- `apps/desktop/src/i18n/locales/en/editor.json`
- `apps/desktop/src/i18n/locales/en/topbar.json`
- `apps/desktop/src/i18n/locales/es/editor.json`
- `apps/desktop/src/i18n/locales/es/topbar.json`
- `apps/desktop/src/i18n/locales/fr/editor.json`
- `apps/desktop/src/i18n/locales/fr/topbar.json`
- `apps/desktop/src/i18n/locales/ja/editor.json`
- `apps/desktop/src/i18n/locales/ja/topbar.json`
- `apps/desktop/src/i18n/locales/zh/editor.json`
- `apps/desktop/src/i18n/locales/zh/topbar.json`
- `apps/desktop/src/index.css`
- `apps/desktop/src/services/commandRegistry.test.ts`
- `apps/desktop/src/services/commandRegistry.ts`
- `apps/desktop/src/services/editorIoService.openFileViewMode.test.ts`
- `apps/desktop/src/services/editorIoService.test.ts`
- `apps/desktop/src/services/editorIoService.ts`
- `apps/desktop/src/services/extension-host/fileViewCapability.test.tsx`
- `apps/desktop/src/services/extension-host/fileViewCapability.tsx`
- `apps/desktop/src/store/appearanceStore.ts`
- `apps/desktop/src/store/editorPrefsStore.test.ts`
- `apps/desktop/src/store/editorPrefsStore.ts`
- `apps/desktop/src/store/editorStore.test.ts`
- `apps/desktop/src/store/editorViewState.ts`
- `apps/desktop/src/store/prefsStore.ts`
- `apps/desktop/src/styles/markdown-preview.css`
- `test/setup.desktop.ts`

## Files containing pre-existing work

Include only the Live preference selectors and settings row removed from
SettingsPage, and the removed `markdownLiveMode` translation objects.
Preserve all Agent management edits in these files.

- `apps/desktop/src/components/pages/SettingsPage.tsx`
- `apps/desktop/src/i18n/locales/de/settings.json`
- `apps/desktop/src/i18n/locales/en/settings.json`
- `apps/desktop/src/i18n/locales/es/settings.json`
- `apps/desktop/src/i18n/locales/fr/settings.json`
- `apps/desktop/src/i18n/locales/ja/settings.json`
- `apps/desktop/src/i18n/locales/zh/settings.json`

## Existing changes excluded from the commit

- `.trellis/spec/cli-adapter/frontend/component-guidelines.md`
- `.trellis/spec/cli-adapter/frontend/directory-structure.md`
- `.trellis/spec/cli-adapter/frontend/index.md`
- `.trellis/spec/cli-adapter/frontend/quality-guidelines.md`
- `.trellis/spec/cli-adapter/frontend/type-safety.md`
- `.trellis/spec/desktop/backend/agent-browser.md`
- `apps/desktop/package.json`
- `apps/desktop/src-tauri/Cargo.lock`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/capabilities/default.json`
- `apps/desktop/src-tauri/gen/schemas/capabilities.json`
- `apps/desktop/src-tauri/src/commands/mod.rs`
- `apps/desktop/src-tauri/src/commands/terminal_commands.rs`
- `apps/desktop/src-tauri/src/lib.rs`
- `apps/desktop/src/components/ai/AdapterSelector.tsx`
- `apps/desktop/src/components/ai/AgentCliTag.tsx`
- `apps/desktop/src/components/ai/AiPanel.browser.test.tsx`
- `apps/desktop/src/components/ai/AiPanel.cli.test.tsx`
- `apps/desktop/src/components/ai/AiPanel.tsx`
- `apps/desktop/src/components/ai/ChatInput.tsx`
- `apps/desktop/src/components/ai/adapterIcons.ts`
- `apps/desktop/src/components/ai/inputModes.test.ts`
- `apps/desktop/src/components/ai/inputModes.tsx`
- `apps/desktop/src/components/settings/CliSettings.test.tsx`
- `apps/desktop/src/components/settings/CliSettings.tsx`
- `apps/desktop/src/components/settings/primitives.tsx`
- `apps/desktop/src/components/terminal/TerminalPanel.test.tsx`
- `apps/desktop/src/components/terminal/TerminalPanel.tsx`
- `apps/desktop/src/components/terminal/TerminalView.tsx`
- `apps/desktop/src/services/cliSessions.ts`
- `apps/desktop/src/store/aiConfigStore.ts`
- `apps/desktop/src/store/terminalStore.ts`
- `packages/cli-adapter/index.ts`
- `packages/cli-adapter/package.json`
- `packages/cli-adapter/src/agentBrowser.test.ts`
- `packages/cli-adapter/src/baseAdapter.ts`
- `packages/cli-adapter/src/catalog.ts`
- `packages/cli-adapter/src/claudeAdapter.test.ts`
- `packages/cli-adapter/src/claudeAdapter.ts`
- `packages/cli-adapter/src/codexAdapter.test.ts`
- `packages/cli-adapter/src/codexAdapter.ts`
- `packages/cli-adapter/src/geminiAdapter.test.ts`
- `packages/cli-adapter/src/geminiAdapter.ts`
- `packages/cli-adapter/src/oneShotAdapter.ts`
- `packages/cli-adapter/src/opencodeAdapter.test.ts`
- `packages/cli-adapter/src/opencodeAdapter.ts`
- `packages/cli-adapter/src/piAdapter.test.ts`
- `packages/cli-adapter/src/piAdapter.ts`
- `packages/cli-adapter/src/probes.test.ts`
- `packages/cli-adapter/src/probes.ts`
- `packages/cli-adapter/src/process.test.ts`
- `packages/cli-adapter/src/qoderAdapter.test.ts`
- `packages/cli-adapter/src/qoderAdapter.ts`
- `packages/cli-adapter/src/registry.test.ts`
- `packages/cli-adapter/src/registry.ts`
- `packages/cli-adapter/src/shell.ts`
- `packages/cli-adapter/src/types.ts`
- `pnpm-lock.yaml`
- `.trellis/tasks/12-27-agent-management/`
- `apps/desktop/src-tauri/src/commands/agent_discovery.rs`
- `apps/desktop/src-tauri/src/commands/agent_process.rs`
- `apps/desktop/src/components/ai/AgentIcon.tsx`
- `apps/desktop/src/components/settings/AddAgent.tsx`
- `apps/desktop/src/components/settings/AgentDetails.tsx`
- `apps/desktop/src/components/settings/cliSettings.css`
- `apps/desktop/src/services/agentCatalog.ts`
- `apps/desktop/src/services/agentRuntime.ts`
- `apps/desktop/src/services/agentUsage.test.ts`
- `apps/desktop/src/services/agentUsage.ts`
- `packages/cli-adapter/src/acpAdapter.test.ts`
- `packages/cli-adapter/src/acpAdapter.ts`
- `packages/cli-adapter/src/agentProcess.ts`
- `packages/cli-adapter/src/sessionAdapter.ts`
- `packages/cli-adapter/src/zcodeAdapter.ts`
- `packages/cli-adapter/src/zcodeFrame.test.ts`
- `packages/cli-adapter/src/zcodeFrame.ts`

## Task bookkeeping

The task files in `.trellis/tasks/12-27-remove-live-mode/` stay outside this
implementation commit. Archive and journal bookkeeping follow separately
when the task is wrapped up.

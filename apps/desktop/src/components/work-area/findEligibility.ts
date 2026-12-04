/**
 * In-document find (⌘F) eligibility — pure predicate, extracted so the gate
 * semantics are unit-testable without mounting WorkArea (whose module graph
 * pulls the whole file-type registry + CodeMirror + Tauri stack into jsdom).
 *
 * Eligible:
 *  - a markdown tab, in EVERY mode (edit / split / preview): the jump's
 *    preview branch (docLineNavBridge / `data-source-line` walk) is
 *    markdown-only and needs the all-modes coverage;
 *  - any tab whose CURRENT mode renders the host CodeMirror pane — the
 *    active edit/source mode (`showCodeMirror`), or a split whose left side
 *    is the shell editor (`showCodeMirrorInSplit`, e.g. unsupported-text
 *    split). Everything below the gate is editor-generic: findInDoc,
 *    findMarks decorations, editor jump routing.
 *
 * Not eligible:
 *  - a code tab in preview mode (CodeFileViewer) — no editor on screen,
 *    ⌘F stays a no-op there (unchanged, intended);
 *  - while the version-history diff view swaps the editor area;
 *  - no active tab.
 *
 * json / html custom CodeMirror editors keep their own CM search panel
 * (searchPanelState.ts) — those are `component` modes, never shell-editor,
 * so they never pass this gate.
 */
export function isFindEligible(input: {
  hasActiveTab: boolean;
  fileType: string | undefined;
  showCodeMirror: boolean;
  showCodeMirrorInSplit: boolean;
  showVersionHistoryDiff: boolean;
}): boolean {
  return input.hasActiveTab
    && !input.showVersionHistoryDiff
    && (input.fileType === 'markdown' || input.showCodeMirror || input.showCodeMirrorInSplit);
}

import { describe, it, expect } from 'vitest';
import { isFindEligible } from './findEligibility';

// The gate the ⌘F keydown handler consults (WorkArea). Pure predicate —
// the cases below mirror the real mode resolutions:
//   code            edit (shell-editor) / preview (CodeFileViewer component)
//   unsupported-text preview (component) / split (hidden shell-editor left)
//   markdown        edit / split / preview — all host CodeMirror or preview
//   excalidraw etc. component editors — never a shell-editor mode
const base = {
  hasActiveTab: true,
  fileType: 'code',
  showCodeMirror: false,
  showCodeMirrorInSplit: false,
  showVersionHistoryDiff: false,
};

describe('isFindEligible (⌘F gate)', () => {
  it('markdown tab is eligible in every mode — fileType alone qualifies (edit/split/preview)', () => {
    // preview mode: no editor pane on screen, yet the jump's preview branch
    // (docLineNavBridge) is markdown-specific — must stay eligible.
    expect(isFindEligible({ ...base, fileType: 'markdown' })).toBe(true);
  });

  it('code tab in edit mode (shell editor pane) is eligible', () => {
    expect(isFindEligible({ ...base, showCodeMirror: true })).toBe(true);
  });

  it('code tab in preview mode (CodeFileViewer) is NOT eligible — ⌘F no-op, same as before', () => {
    expect(isFindEligible({ ...base })).toBe(false);
  });

  it('split whose left side is the shell editor is eligible (unsupported-text split)', () => {
    expect(isFindEligible({ ...base, fileType: 'unsupported-text', showCodeMirrorInSplit: true })).toBe(true);
  });

  it('component-mode editor types (excalidraw / rich-text / web) are NOT eligible', () => {
    expect(isFindEligible({ ...base, fileType: 'excalidraw' })).toBe(false);
    expect(isFindEligible({ ...base, fileType: 'richtext' })).toBe(false);
  });

  it('version-history diff vetoes eligibility even for markdown with an editor on screen', () => {
    expect(isFindEligible({ ...base, fileType: 'markdown', showCodeMirror: true, showVersionHistoryDiff: true })).toBe(false);
  });

  it('no active tab is NOT eligible', () => {
    expect(isFindEligible({ ...base, hasActiveTab: false, fileType: 'markdown', showCodeMirror: true })).toBe(false);
  });
});

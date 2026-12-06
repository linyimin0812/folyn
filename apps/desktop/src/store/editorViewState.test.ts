import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useEditorViewStateStore } from './editorViewState';
import { useEditorStore } from './editorStore';

beforeEach(() => {
  useEditorViewStateStore.setState({
    cursorLine: 1,
    cursorCol: 1,
    wordCount: 0,
    outlineVisible: false,
    markmapMode: false,
    aiPanelVisible: false,
    terminalPanelVisible: false,
    terminalInRightDock: false,
    terminalRightWidth: 300,
    versionHistoryVisible: false,
    versionHistorySelection: { selectedKey: null, snapshotContent: null, snapshotError: null },
    pendingDocLineJump: null,
  });
  useEditorStore.setState({ tabs: [], activeTabId: null });
});

describe('useEditorViewStateStore', () => {
  it('defaults match old editorStore (1/1/0/false/false)', () => {
    const s = useEditorViewStateStore.getState();
    expect(s.cursorLine).toBe(1);
    expect(s.cursorCol).toBe(1);
    expect(s.wordCount).toBe(0);
    expect(s.outlineVisible).toBe(false);
    expect(s.aiPanelVisible).toBe(false);
    expect(s.terminalPanelVisible).toBe(false);
    expect(s.terminalInRightDock).toBe(false);
    expect(s.terminalRightWidth).toBe(300);
    expect(s.versionHistoryVisible).toBe(false);
  });

  it('setWordCount updates wordCount', () => {
    useEditorViewStateStore.getState().setWordCount(42);
    expect(useEditorViewStateStore.getState().wordCount).toBe(42);
  });

  it('toggleOutline flips outlineVisible', () => {
    useEditorViewStateStore.getState().toggleOutline();
    expect(useEditorViewStateStore.getState().outlineVisible).toBe(true);
    useEditorViewStateStore.getState().toggleOutline();
    expect(useEditorViewStateStore.getState().outlineVisible).toBe(false);
  });

  it('markmapMode defaults false and setMarkmapMode updates it (no-op when equal)', () => {
    expect(useEditorViewStateStore.getState().markmapMode).toBe(false);
    useEditorViewStateStore.getState().setMarkmapMode(true);
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
    useEditorViewStateStore.getState().setMarkmapMode(false);
    expect(useEditorViewStateStore.getState().markmapMode).toBe(false);
    // Same-value writes keep the SAME state object (mirror of setOutlineVisible's
    // no-op guard — subscribers must not re-render on a no-op write).
    const before = useEditorViewStateStore.getState();
    useEditorViewStateStore.getState().setMarkmapMode(false);
    expect(useEditorViewStateStore.getState()).toBe(before);
  });

  it('toggleAiPanel flips aiPanelVisible', () => {
    useEditorViewStateStore.getState().toggleAiPanel();
    expect(useEditorViewStateStore.getState().aiPanelVisible).toBe(true);
  });

  it('openTerminalDock shows the terminal panel and keeps AI available', () => {
    useEditorViewStateStore.getState().openTerminalDock();
    const s = useEditorViewStateStore.getState();
    expect(s.terminalPanelVisible).toBe(true);
    expect(s.aiPanelVisible).toBe(false);
  });

  it('openTerminalDock keeps the AI panel visible when it was already open', () => {
    useEditorViewStateStore.getState().toggleAiPanel();
    useEditorViewStateStore.getState().openTerminalDock();
    const s = useEditorViewStateStore.getState();
    expect(s.aiPanelVisible).toBe(true);
    expect(s.terminalPanelVisible).toBe(true);
  });

  it('showTerminalInRightDock moves the terminal to the right dock', () => {
    useEditorViewStateStore.getState().openTerminalDock();
    useEditorViewStateStore.getState().showTerminalInRightDock();
    const s = useEditorViewStateStore.getState();
    expect(s.terminalPanelVisible).toBe(false);
    expect(s.terminalInRightDock).toBe(true);
  });

  it('setTerminalRightWidth updates the right dock width', () => {
    useEditorViewStateStore.getState().setTerminalRightWidth(420);
    expect(useEditorViewStateStore.getState().terminalRightWidth).toBe(420);
  });

  it('closeTerminalPanel hides only the terminal panel', () => {
    useEditorViewStateStore.getState().showTerminalInRightDock();
    useEditorViewStateStore.getState().closeTerminalPanel();
    expect(useEditorViewStateStore.getState().terminalPanelVisible).toBe(false);
    expect(useEditorViewStateStore.getState().terminalInRightDock).toBe(false);
    expect(useEditorViewStateStore.getState().aiPanelVisible).toBe(false);
  });

  it('setCursorPosition updates cursor fields immediately and writes the active tab cursor (debounced)', () => {
    vi.useFakeTimers();
    try {
      useEditorStore.setState({
        tabs: [
          { id: 't1', name: 'a.md', path: 'a.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
          { id: 't2', name: 'b.md', path: 'b.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
        ],
        activeTabId: 't1',
      });

      useEditorViewStateStore.getState().setCursorPosition(7, 3);

      // Runtime fields are synchronous (status bar + cursor-sync read them
      // per move); the per-tab restore write is debounced — every keystroke
      // used to map the whole tabs array and re-render the TabBar.
      expect(useEditorViewStateStore.getState().cursorLine).toBe(7);
      expect(useEditorViewStateStore.getState().cursorCol).toBe(3);
      expect(useEditorStore.getState().tabs[0].cursorLine).toBeUndefined();

      vi.advanceTimersByTime(400);

      const tabs = useEditorStore.getState().tabs;
      expect(tabs[0].cursorLine).toBe(7);
      expect(tabs[0].cursorCol).toBe(3);
      expect(tabs[1].cursorLine).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('setCursorPosition is a no-op on tabs when no active tab', () => {
    useEditorStore.setState({ tabs: [], activeTabId: null });
    useEditorViewStateStore.getState().setCursorPosition(5, 2);
    expect(useEditorViewStateStore.getState().cursorLine).toBe(5);
    expect(useEditorViewStateStore.getState().cursorCol).toBe(2);
    expect(useEditorStore.getState().tabs).toEqual([]);
  });

  it('setEditorScrollTop writes the editorScrollTop onto the active tab', () => {
    useEditorStore.setState({
      tabs: [
        { id: 't1', name: 'a.md', path: 'a.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
        { id: 't2', name: 'b.md', path: 'b.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
      ],
      activeTabId: 't1',
    });

    useEditorViewStateStore.getState().setEditorScrollTop(480);

    const tabs = useEditorStore.getState().tabs;
    expect(tabs[0].editorScrollTop).toBe(480);
    expect(tabs[1].editorScrollTop).toBeUndefined();
  });

  it('setEditorScrollTop is a no-op when no active tab', () => {
    useEditorStore.setState({ tabs: [], activeTabId: null });
    useEditorViewStateStore.getState().setEditorScrollTop(100);
    expect(useEditorStore.getState().tabs).toEqual([]);
  });

  it('setEditorScrollTopForTab writes onto the NAMED tab, not the active one', () => {
    // Regression for the trailing-debounce race: scroll scheduled while
    // t1 active, flush fires after activeTabId already flipped to t2.
    // setEditorScrollTopForTab must still write to t1 (the scrolled tab).
    useEditorStore.setState({
      tabs: [
        { id: 't1', name: 'a.md', path: 'a.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
        { id: 't2', name: 'b.md', path: 'b.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
      ],
      activeTabId: 't2',
    });

    useEditorViewStateStore.getState().setEditorScrollTopForTab('t1', 480);

    const tabs = useEditorStore.getState().tabs;
    expect(tabs[0].editorScrollTop).toBe(480);
    expect(tabs[1].editorScrollTop).toBeUndefined();
  });

  it('setPreviewScrollTopForTab writes onto the NAMED tab, not the active one', () => {
    useEditorStore.setState({
      tabs: [
        { id: 't1', name: 'a.md', path: 'a.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
        { id: 't2', name: 'b.md', path: 'b.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files' },
      ],
      activeTabId: 't2',
    });

    useEditorViewStateStore.getState().setPreviewScrollTopForTab('t1', 320);

    const tabs = useEditorStore.getState().tabs;
    expect(tabs[0].previewScrollTop).toBe(320);
    expect(tabs[1].previewScrollTop).toBeUndefined();
  });

  it('toggleVersionHistory flips versionHistoryVisible', () => {
    useEditorViewStateStore.getState().toggleVersionHistory();
    expect(useEditorViewStateStore.getState().versionHistoryVisible).toBe(true);
    useEditorViewStateStore.getState().toggleVersionHistory();
    expect(useEditorViewStateStore.getState().versionHistoryVisible).toBe(false);
  });

  it('setVersionHistoryVisible sets an explicit value', () => {
    useEditorViewStateStore.getState().setVersionHistoryVisible(true);
    expect(useEditorViewStateStore.getState().versionHistoryVisible).toBe(true);
    useEditorViewStateStore.getState().setVersionHistoryVisible(false);
    expect(useEditorViewStateStore.getState().versionHistoryVisible).toBe(false);
  });

  it('defaults versionHistorySelection to empty (no selected key, no content)', () => {
    const s = useEditorViewStateStore.getState().versionHistorySelection;
    expect(s.selectedKey).toBeNull();
    expect(s.snapshotContent).toBeNull();
    expect(s.snapshotError).toBeNull();
  });

  it('setVersionHistorySelection writes the selection payload', () => {
    const content = 'snapshot body';
    useEditorViewStateStore.getState().setVersionHistorySelection({
      selectedKey: 'abc',
      snapshotContent: content,
      snapshotError: null,
    });
    const s = useEditorViewStateStore.getState().versionHistorySelection;
    expect(s.selectedKey).toBe('abc');
    expect(s.snapshotContent).toBe(content);
    expect(s.snapshotError).toBeNull();
  });

  it('setVersionHistoryVisible clears the selection when hiding', () => {
    useEditorViewStateStore.getState().setVersionHistorySelection({
      selectedKey: 'abc',
      snapshotContent: 'snapshot body',
      snapshotError: null,
    });
    useEditorViewStateStore.getState().setVersionHistoryVisible(false);
    const s = useEditorViewStateStore.getState().versionHistorySelection;
    expect(s.selectedKey).toBeNull();
    expect(s.snapshotContent).toBeNull();
  });

  it('toggleVersionHistory clears the selection when toggling off', () => {
    useEditorViewStateStore.getState().setVersionHistoryVisible(true);
    useEditorViewStateStore.getState().setVersionHistorySelection({
      selectedKey: 'abc',
      snapshotContent: 'snapshot body',
      snapshotError: null,
    });
    useEditorViewStateStore.getState().toggleVersionHistory();
    expect(useEditorViewStateStore.getState().versionHistoryVisible).toBe(false);
    expect(useEditorViewStateStore.getState().versionHistorySelection.selectedKey).toBeNull();
  });
});

describe('pendingDocLineJump (global-search open-jump slot)', () => {
  it('defaults to null', () => {
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
  });

  it('requestDocLineJump writes path, line and the match columns', () => {
    useEditorViewStateStore.getState().requestDocLineJump('/vault/note.md', 7, 4, 10);
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toEqual({
      path: '/vault/note.md',
      line: 7,
      colStart: 4,
      colEnd: 10,
    });
  });

  it('requestDocLineJump without match columns stores a line-only jump', () => {
    useEditorViewStateStore.getState().requestDocLineJump('/vault/note.md', 3);
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toEqual({
      path: '/vault/note.md',
      line: 3,
    });
  });

  it('a new request supersedes the pending one (the latest click wins)', () => {
    useEditorViewStateStore.getState().requestDocLineJump('/vault/a.md', 7);
    useEditorViewStateStore.getState().requestDocLineJump('/vault/b.md', 12, 0, 6);
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toEqual({
      path: '/vault/b.md',
      line: 12,
      colStart: 0,
      colEnd: 6,
    });
  });

  it('consumeDocLineJump clears the slot', () => {
    useEditorViewStateStore.getState().requestDocLineJump('/vault/note.md', 7);
    useEditorViewStateStore.getState().consumeDocLineJump();
    expect(useEditorViewStateStore.getState().pendingDocLineJump).toBeNull();
  });

  it('consumeDocLineJump with no pending jump is a state-identity no-op (no re-render churn)', () => {
    const before = useEditorViewStateStore.getState();
    useEditorViewStateStore.getState().consumeDocLineJump();
    expect(useEditorViewStateStore.getState()).toBe(before);
  });
});

/**
 * PRD §12: the live (single-column) editing view carries the SAME right-middle
 * floating tool rail as the reading view (shared markdownToolRail buttons):
 * markmap / outline / presentation. Markmap in live mode is "enter mindmap" —
 * flip to reading mode with markmap on (flag first, then the mode switch).
 * Outside live mode the pane shows no rail.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import type { FileTab } from '@/store/editorStore';
import { useEditorStore } from '@/store/editorStore';
import { useEditorViewStateStore } from '@/store/editorViewState';

// The CodeMirror editor is not under test — the rail is DOM around it.
vi.mock('@/editor/EditorView', () => ({ FolynEditor: () => null }));

import { EditorPane } from './EditorPane';

function pane(tab: Partial<FileTab>, markdownLive: boolean) {
  return (
    <EditorPane
      activeTab={{ id: 't', name: 'a.md', path: '/vault/a.md', content: '', fileType: 'markdown', ...tab } as FileTab}
      markdownLive={markdownLive}
      onContentChange={() => {}}
      onSave={() => {}}
      externalContentVersion={0}
      showLineNumbers={false}
      tabSize={2}
      wrapColumn={0}
      editorFont=""
      editorFontSize={14}
    />
  );
}

afterEach(() => {
  cleanup();
  useEditorViewStateStore.setState({ markmapMode: false, outlineVisible: false });
  useEditorStore.setState({ viewMode: 'split', tabs: [], activeTabId: null });
});

describe('EditorPane live-mode tool rail', () => {
  it('renders the three rail buttons in live mode (markmap, outline, presentation)', () => {
    render(pane({}, true));

    // zh titles (test i18n default): markmap / outline / presentation.
    expect(screen.getByTitle('思维导图预览')).toBeTruthy();
    expect(screen.getByTitle('大纲')).toBeTruthy();
    expect(screen.getByTitle('演示模式 (Ctrl/Cmd+Shift+F5)')).toBeTruthy();
  });

  it('shows no rail outside live mode (source/split editor stays bare)', () => {
    render(pane({}, false));
    expect(screen.queryByTitle('思维导图预览')).toBeNull();
    expect(screen.queryByTitle('大纲')).toBeNull();
    expect(screen.queryByTitle('演示模式 (Ctrl/Cmd+Shift+F5)')).toBeNull();
  });

  it('markmap button enters reading mode with markmap ON (flag first, then mode)', () => {
    useEditorStore.setState({
      tabs: [{ id: 't', name: 'a.md', path: '/vault/a.md', content: '', isDirty: false, fileType: 'markdown', activity: 'files', viewMode: 'live' }],
      activeTabId: 't',
      viewMode: 'live',
    });
    render(pane({}, true));

    fireEvent.click(screen.getByTitle('思维导图预览'));

    // Both halves of "enter markmap": the flag AND the mode switch.
    expect(useEditorViewStateStore.getState().markmapMode).toBe(true);
    expect(useEditorStore.getState().viewMode).toBe('preview');
    // The per-tab saved mode is persisted too (a manual mode switch does).
    expect(useEditorStore.getState().tabs[0].viewMode).toBe('preview');
  });

  it('outline button toggles the shared outlineVisible state', () => {
    render(pane({}, true));
    fireEvent.click(screen.getByTitle('大纲'));
    expect(useEditorViewStateStore.getState().outlineVisible).toBe(true);
    fireEvent.click(screen.getByTitle('大纲'));
    expect(useEditorViewStateStore.getState().outlineVisible).toBe(false);
  });
});

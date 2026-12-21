import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { useEditorStore, type FileTab } from '@/store/editorStore';
import { bindWebviewLifecycle, webviewCache } from './WebViewer';

const webTab = (id: string): FileTab => ({
  id,
  name: 'example.com',
  path: 'https://example.com',
  content: '',
  isDirty: false,
  fileType: 'web',
  activity: 'files',
});

describe('webview lifecycle binding', () => {
  beforeEach(() => {
    webviewCache.clear();
    useEditorStore.setState({ tabs: [], activeTabId: null });
    vi.mocked(invoke).mockClear();
  });

  afterEach(() => {
    webviewCache.clear();
    useEditorStore.setState({ tabs: [], activeTabId: null });
  });

  it('closes the cached webview when its (already inactive) tab closes', async () => {
    const tab = webTab('web:https://example.com');
    useEditorStore.setState({ tabs: [tab], activeTabId: tab.id });
    webviewCache.set(tab.id, { label: 'wv-1', url: tab.path });

    const unbind = bindWebviewLifecycle();
    // Switch away, then close the inactive tab — no WebViewer is mounted.
    useEditorStore.setState({ activeTabId: 'markdown-tab' });
    useEditorStore.setState({ tabs: [] });

    expect(webviewCache.has(tab.id)).toBe(false);
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('close_webview', { label: 'wv-1' });
    });
    unbind();
  });
});

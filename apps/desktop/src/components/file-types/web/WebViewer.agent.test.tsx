import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { useEditorStore } from '@/store/editorStore';
import { useBrowserTurn } from '@/store/browserTurnStore';
import { WebViewer, webviewCache } from './WebViewer';

vi.mock('@/utils/shellSidecar', () => ({ isMacPlatform: () => true }));
const label = 'wv-agent-test';
const url = 'https://example.com/';
afterEach(() => {
  cleanup();
  webviewCache.clear();
  useBrowserTurn.setState({ turn: null });
  useEditorStore.setState({ activeTabId: null, tabs: [] });
  vi.unstubAllGlobals();
});

it('takes over the very same page without importing, reloading or closing it', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useEditorStore.setState({ activeTabId: label, tabs: [{
    id: label, path: url, name: 'test', fileType: 'web', activity: 'files', isDirty: false, content: '',
  }] });
  useBrowserTurn.setState({ turn: { label, sessionId: 'session', stopping: false } });
  webviewCache.set(label, { label, url });
  render(<WebViewer filePath={url} tabId={label} content="" onSave={vi.fn()} onChange={vi.fn()} />);
  expect(invoke).toHaveBeenCalledWith('browser_page_ready', { label });
  expect(screen.queryByRole('group', { name: '从 Chrome 导入数据' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '接管' }));
  await waitFor(() => expect(screen.getByText(/由你操作/)).toBeTruthy());
  expect(webviewCache.get(label)?.label).toBe(label);
  expect(invoke).toHaveBeenCalledWith('stop_browser_turn', { label });
  for (const cmd of ['sync_chrome_cookies', 'navigate_webview', 'create_webview', 'close_webview']) {
    expect(invoke).not.toHaveBeenCalledWith(cmd, expect.anything());
  }
});

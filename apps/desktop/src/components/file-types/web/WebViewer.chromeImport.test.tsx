import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEditorStore } from '@/store/editorStore';
import { useToastStore } from '@/store/toastStore';
import { isMacPlatform } from '@/utils/shellSidecar';
import { useChromeImportStore } from './chromeImportStore';
import { WebViewer, webviewCache } from './WebViewer';

vi.mock('@/utils/shellSidecar', () => ({ isMacPlatform: vi.fn() }));

const tabId = 'web:example';
const filePath = 'https://example.com';
const label = 'wv-example';

function renderViewer() {
  return render(<WebViewer filePath={filePath} tabId={tabId} content="" onChange={vi.fn()} onSave={vi.fn()} />);
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.mocked(isMacPlatform).mockReturnValue(true);
  useChromeImportStore.setState({ visible: true, busy: false, error: null });
  useEditorStore.setState({
    activeTabId: tabId,
    tabs: [{ id: tabId, name: 'example', path: filePath, content: '', isDirty: false, fileType: 'web', activity: 'files' }],
  });
  webviewCache.set(tabId, { label, url: filePath });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  webviewCache.clear();
  useEditorStore.setState({ activeTabId: null, tabs: [] });
  useToastStore.setState({ queue: [] });
  vi.unstubAllGlobals();
});

describe('Chrome import prompt', () => {
  it('enables import when the page finishes before native creation returns', async () => {
    webviewCache.clear();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 700, 500));
    let finishCreation!: () => void;
    const creation = new Promise<void>((resolve) => { finishCreation = resolve; });
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'create_webview') await creation;
    });
    renderViewer();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('create_webview', expect.anything()));
    const args = vi.mocked(invoke).mock.calls.find(([cmd]) => cmd === 'create_webview')?.[1];
    const event = 'webview://load-finished';
    const onLoad = vi.mocked(listen).mock.calls.find(([name]) => name === event)?.[1];
    if (!onLoad || !args || !('label' in args)) throw new Error('Missing webview creation or load listener');
    await act(async () => { await onLoad({ event, id: 1, payload: { label: args.label, url: filePath } }); });
    expect(screen.getByText('正在连接…')).toBeTruthy();
    finishCreation();
    await waitFor(() => expect(screen.getByRole('button', { name: '导入' }).hasAttribute('disabled')).toBe(false));
    expect(invoke).not.toHaveBeenCalledWith('sync_chrome_cookies', expect.anything());
  });

  it('reserves room for the prompt while the webview is loading', () => {
    webviewCache.clear();
    renderViewer();
    const button = screen.getByRole('button', { name: '导入' });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByText('正在连接…')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('can be dismissed across remounts and reopened without importing', () => {
    const view = renderViewer();
    const banner = screen.getByRole('group', { name: '从 Chrome 导入数据' });
    expect(banner.previousElementSibling?.classList.contains('web-viewer-bar')).toBe(true);
    expect(banner.nextElementSibling?.classList.contains('web-viewer-body')).toBe(true);
    expect(banner.textContent).toContain('将你的 Cookie 导入内置浏览器');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    view.unmount();
    renderViewer();
    expect(screen.queryByText('从 Chrome 导入数据')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '从 Chrome 导入 Cookie' }));
    expect(screen.getByText('从 Chrome 导入数据')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('sync_chrome_cookies', { label });
  });

  it('leaves the prompt open on failure and keeps the current page after a successful retry', async () => {
    let attempts = 0;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command !== 'sync_chrome_cookies') return;
      if (++attempts === 1) throw new Error('denied');
      return { imported: 3, applied: 3, skipped: 0 };
    });
    renderViewer();
    fireEvent.click(screen.getByRole('button', { name: '导入' }));
    const pending = screen.getByRole('button', { name: '正在导入…' });
    expect(pending.hasAttribute('disabled')).toBe(true);
    fireEvent.click(pending);
    const retry = await screen.findByRole('button', { name: '导入' });
    expect(attempts).toBe(1);
    expect(screen.getByRole('alert').textContent).toContain('denied');
    expect(invoke).not.toHaveBeenCalledWith('navigate_webview', { label, action: 'reload' });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText('从 Chrome 导入数据')).toBeNull());
    expect(invoke).not.toHaveBeenCalledWith('navigate_webview', { label, action: 'reload' });
    expect(attempts).toBe(2);
    expect(useToastStore.getState().queue[0]?.message).toBe('已从 Chrome 导入 3 个 Cookie');
  });

  it('hides both import controls outside macOS', () => {
    vi.mocked(isMacPlatform).mockReturnValue(false);
    renderViewer();
    expect(screen.queryByText('从 Chrome 导入数据')).toBeNull();
    expect(screen.queryByRole('button', { name: '从 Chrome 导入 Cookie' })).toBeNull();
  });
});

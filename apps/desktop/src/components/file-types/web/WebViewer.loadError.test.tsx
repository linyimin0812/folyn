import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEditorStore } from '@/store/editorStore';
import { WebViewer, webviewCache } from './WebViewer';

const tabId = 'web:lan';
const filePath = 'https://192.0.2.1/';

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 700, 500));
  useEditorStore.setState({
    activeTabId: tabId,
    tabs: [{ id: tabId, name: 'lan', path: filePath, content: '', isDirty: false, fileType: 'web', activity: 'files' }],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  webviewCache.clear();
  useEditorStore.setState({ activeTabId: null, tabs: [] });
});

function renderViewer() {
  render(<WebViewer filePath={filePath} tabId={tabId} content="" onChange={vi.fn()} onSave={vi.fn()} />);
}

it('shows the native creation error instead of an unknown load error', async () => {
  vi.mocked(invoke).mockRejectedValueOnce({ category: 'internal', detail: 'Failed to create webview' });
  renderViewer();
  await screen.findByText('页面无法打开');
  expect(screen.queryByText('加载页面时发生了未知错误。')).toBeNull();
  expect(screen.getByText('Failed to create webview')).toBeTruthy();
});

it('keeps the TLS error if a pending blank-page probe finishes later and retries on request', async () => {
  vi.useFakeTimers();
  let finishProbe!: (value: string) => void;
  const probe = new Promise<string>((resolve) => { finishProbe = resolve; });
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === 'check_webview_content') return probe;
  });
  renderViewer();
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  await vi.waitFor(() => expect(webviewCache.has(tabId)).toBe(true));
  const label = webviewCache.get(tabId)?.label;
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('check_webview_content', { label }));
  const event = 'webview://load-failed';
  const onError = vi.mocked(listen).mock.calls.find(([name]) => name === event)?.[1];
  if (!onError) throw new Error('Missing webview error listener');
  act(() => onError({ event, id: 1, payload: { label, code: 'tls', message: 'Untrusted certificate' } }));
  await act(async () => { finishProbe('{"blank":true}'); });
  expect(screen.queryByText('加载页面时发生了未知错误。')).toBeNull();
  expect(screen.getByText('无法建立安全连接')).toBeTruthy();
  expect(screen.getByText('Untrusted certificate')).toBeTruthy();
  cleanup();
  renderViewer();
  expect(screen.getByText('Untrusted certificate')).toBeTruthy();
  vi.useRealTimers();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(screen.getByText('正在连接…')).toBeTruthy();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('close_webview', { label }));
  await waitFor(() => expect(webviewCache.get(tabId)?.label).toBeTruthy());
  expect(webviewCache.get(tabId)?.label).not.toBe(label);
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEditorStore } from '@/store/editorStore';
import { useToastStore } from '@/store/toastStore';
import { openBrowserTab } from '@/services/editorIoService';
import { BROWSER_HOME_URL, resolveBrowserAddress } from '@/utils/browserAddress';
import { WebViewer, webviewCache } from './WebViewer';

function ActiveWebTab() {
  const tab = useEditorStore(s => s.tabs.find(t => t.id === s.activeTabId));
  return tab ? <WebViewer content="" filePath={tab.path} tabId={tab.id} onChange={vi.fn()} onSave={vi.fn()} /> : null;
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useEditorStore.setState({ tabs: [], activeTabId: null, mruOrder: [] });
});
afterEach(() => {
  cleanup();
  webviewCache.clear();
  useEditorStore.setState({ tabs: [], activeTabId: null });
  useToastStore.setState({ queue: [] });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('manual browser tabs', () => {
  it('opens independent local pages and can switch back to another page', () => {
    openBrowserTab();
    const first = useEditorStore.getState().activeTabId!;
    openBrowserTab();
    const second = useEditorStore.getState().activeTabId!;
    expect(second).not.toEqual(first);
    expect(useEditorStore.getState().tabs.map(t => t.path)).toEqual([BROWSER_HOME_URL, BROWSER_HOME_URL]);
    render(<ActiveWebTab />);
    expect(document.activeElement).toBe(screen.getByLabelText('搜索或输入网址'));
    expect(invoke).not.toHaveBeenCalledWith('create_webview', expect.anything());
    act(() => useEditorStore.getState().setWebTabUrl(first, 'https://example.org/'));
    fireEvent.click(screen.getByRole('button', { name: 'example.org' }));
    expect(useEditorStore.getState().activeTabId).toEqual(first);
  });

  it('uses the same tab and native view for home, address entry and redirects', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 700, 500));
    openBrowserTab();
    const id = useEditorStore.getState().activeTabId!;
    render(<ActiveWebTab />);
    const input = screen.getByLabelText('搜索或输入网址');
    fireEvent.change(input, { target: { value: 'localhost:5173' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(webviewCache.has(id)).toBe(true));
    const label = webviewCache.get(id)!.label;
    expect(invoke).toHaveBeenCalledWith('create_webview', expect.objectContaining({ label, url: 'http://localhost:5173/' }));
    const event = 'webview://load-finished';
    const loaded = vi.mocked(listen).mock.calls.filter(([name]) => name === event).at(-1)![1];
    const finish = (url: string) => act(async () => { await loaded({ event, id: 1, payload: { label, url } }); });
    const favicon = 'webview://favicon';
    const onIcon = vi.mocked(listen).mock.calls.filter(([name]) => name === favicon).at(-1)![1];
    const icon = (url: string, icons: string[]) => act(() => onIcon({ event: favicon, id: 2, payload: { label, url, icons } }));
    await finish('http://localhost:5173/');
    expect(useEditorStore.getState().tabs[0].webIcons).toEqual(['http://localhost:5173/favicon.ico']);
    icon('http://localhost:5173/', ['http://localhost:5173/site.svg']);
    expect(useEditorStore.getState().tabs[0].webIcons?.[0]).toBe('http://localhost:5173/site.svg');
    const address = screen.getByLabelText('地址栏') as HTMLInputElement;
    fireEvent.change(address, { target: { value: 'example.org' } });
    fireEvent.submit(address.closest('form')!);
    expect(invoke).toHaveBeenCalledWith('load_url_webview', { label, url: 'https://example.org/' });
    await finish('https://www.example.org/news');
    icon('http://localhost:5173/', ['http://localhost:5173/old.svg']);
    expect(useEditorStore.getState().tabs[0].webIcons).toEqual(['https://www.example.org/favicon.ico']);
    icon('https://www.example.org/news', ['asset://local/test.png', 'https://cdn.example.org/icon.png']);
    expect(useEditorStore.getState().tabs[0].webIcons).toEqual(['https://cdn.example.org/icon.png', 'https://www.example.org/favicon.ico']);
    expect(address.value).toBe('https://www.example.org/news');
    expect(useEditorStore.getState().tabs).toMatchObject([{ id, name: 'www.example.org', path: address.value }]);
    expect(webviewCache.get(id)?.label).toBe(label);
    expect(invoke).not.toHaveBeenCalledWith('close_webview', expect.anything());
  });

  it('rejects unsafe input, and searches only on submit', () => {
    openBrowserTab();
    render(<ActiveWebTab />);
    const address = screen.getByLabelText('地址栏');
    fireEvent.change(address, { target: { value: 'javascript:alert(1)' } });
    fireEvent.submit(address.closest('form')!);
    expect(useToastStore.getState().queue).toHaveLength(1);
    fireEvent.change(address, { target: { value: '测试 A&B' } });
    expect(useEditorStore.getState().tabs[0].path).toBe(BROWSER_HOME_URL);
    fireEvent.submit(address.closest('form')!);
    const url = new URL(useEditorStore.getState().tabs[0].path);
    expect(url.searchParams.get('q')).toBe('测试 A&B');
  });

  it('resolves regular links by the current page instead of a stale initial URL', () => {
    const editor = useEditorStore.getState();
    editor.openWebTab('https://example.org');
    const id = useEditorStore.getState().activeTabId!;
    editor.setWebTabUrl(id, 'https://example.org/');
    editor.openWebTab('https://example.org');
    expect(useEditorStore.getState().tabs).toHaveLength(1);
    editor.setWebTabUrl(id, 'https://another.example/');
    editor.openWebTab('https://example.org');
    expect(useEditorStore.getState().activeTabId).not.toBe(id);
    expect(useEditorStore.getState().tabs.map(tab => tab.path)).toEqual(['https://another.example/', 'https://example.org']);
  });
});

it.each([
  ['example.org/path', 'https://example.org/path'],
  ['https://localhost:3000/a', 'https://localhost:3000/a'],
  ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
  ['[::1]:4173', 'http://[::1]:4173/'],
  ['http://', null], ['file:///tmp/note', null], ['data:text/html,x', null],
  ['localhost:bogus', null], ['https://user:pass@host', null], ['tauri://localhost', null],
])('resolves %s', (input, expected) => expect(resolveBrowserAddress(input!)).toBe(expected));

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openPath } from '@tauri-apps/plugin-opener';
import { useGlobalShortcuts } from '@/hooks/useGlobalShortcuts';
import { useNavStore } from '@/store/navStore';
import { useEditorStore } from '@/store/editorStore';
import { openBrowserTab } from '@/services/editorIoService';

import { useBrowserLibrary } from './browserLibrary';
import { recordDownload, useDownloads } from './browserDownloads';
import { WebViewer, webviewCache } from './WebViewer';

interface TestItem { text?: string; action?: () => void; items?: TestItem[] }
const native = vi.hoisted(() => {
  const popup = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  return { popup, close, create: vi.fn(async (_options: { items: TestItem[] }) => ({ popup, close })) };
});
vi.mock('@tauri-apps/api/menu', () => ({ Menu: { new: native.create } }));
vi.mock('@tauri-apps/api/dpi', () => ({ LogicalPosition: class { constructor(public x: number, public y: number) {} } }));

vi.mock('@tauri-apps/api/path', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/path')>(),
  downloadDir: async () => '/test/Downloads',
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: vi.fn() }));
vi.mock('@/utils/shellSidecar', () => ({ isMacPlatform: () => true }));

const more = () => fireEvent.click(screen.getByRole('button', { name: '更多' }));
const select = (name: string | RegExp) => fireEvent.click(screen.getByRole('menuitem', { name }));
const editor = useEditorStore.getState;
const library = useBrowserLibrary.getState;

function home() {
  openBrowserTab();
  render(<WebViewer content="" filePath={editor().tabs.at(-1)!.path} tabId={editor().activeTabId!} onSave={vi.fn()} onChange={vi.fn()} />);
}

beforeEach(() => {
  useEditorStore.setState({ tabs: [], activeTabId: null, closedWebTabs: [], mruOrder: [] });
  useBrowserLibrary.setState({ history: [], bookmarks: [] });
  useDownloads.setState({ items: [] });
});

afterEach(() => {
  cleanup();
  webviewCache.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('renders all six items, disables empty restore, and creates a new tab', () => {
  home();
  more();
  expect(screen.getAllByRole('menuitem')).toHaveLength(6);
  expect(screen.getByRole('menuitem', { name: '重新打开关闭的标签页' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByText('⌥⌘L')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  more();
  select('新标签页');
  expect(editor().tabs).toHaveLength(2);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('keeps shortcuts available in the workspace after closing the last tab', () => {
  useNavStore.getState().setCurrentPage('editor');
  renderHook(() => useGlobalShortcuts());
  fireEvent.keyDown(document.body, { key: 't', metaKey: true });
  expect(editor().tabs).toHaveLength(1);
  const first = editor().activeTabId!;
  act(() => editor().closeTab(first));
  fireEvent.keyDown(document.body, { key: 'T', metaKey: true, shiftKey: true });
  expect(editor().tabs).toHaveLength(1);
  expect(editor().activeTabId).not.toBe(first);
});

it('reopens an independent instance, skipping agent tabs and ordinary files', () => {
  editor().openWebTab('https://one.test/', 'One');
  const first = editor().tabs[0];
  editor().addTab({ ...first, id: 'wv-agent-1' });
  editor().addTab({ ...first, id: 'a.md', fileType: 'markdown' });
  editor().addTab({ ...first, id: 'web:second' });
  editor().closeOthers('web:second');
  expect(editor().closedWebTabs).toEqual([{ path: first.path, name: first.name }]);
  home();
  more();
  select('重新打开关闭的标签页');
  expect(editor().tabs.at(-1)).toMatchObject({ path: first.path, name: 'One' });
  expect(editor().activeTabId).not.toBe(first.id);
  expect(editor().closedWebTabs).toHaveLength(0);
});

it('restores the latest ordinary tab with Shift+Cmd+T', () => {
  editor().openWebTab('https://one.test/');
  editor().closeTab(editor().activeTabId!);
  home();
  fireEvent.keyDown(document, { key: 'T', shiftKey: true, metaKey: true });
  expect(editor().tabs.at(-1)?.path).toBe('https://one.test/');
});

it('records recent unique URLs, removes single entries and clears the list', () => {
  for (const url of ['https://one.test/', 'https://two.test/', 'https://one.test/', 'https://user:pw@never.test/']) {
    library().visit(url);
  }
  expect(library().history.map(item => item.title)).toEqual(['one.test', 'two.test']);
  home();
  fireEvent.keyDown(document, { key: 'y', metaKey: true });
  select('移除 one.test');
  expect(library().history).toHaveLength(1);
  select('清空历史记录');
  expect(screen.getByText('暂无浏览记录')).toBeTruthy();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('stores browser lists separately and keeps the newest 500 distinct pages', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { setItem: (key: string, value: string) => storage.set(key, value) });
  const history = Array.from({ length: 500 }, (_, i) => ({ title: String(i), url: `https://one.test/${i}` }));
  useBrowserLibrary.setState({ history });
  library().visit('https://two.test/');
  library().bookmark('https://two.test/');
  const visits = JSON.parse(storage.get('folyn:browser:history')!);
  expect(visits).toHaveLength(500);
  expect(visits[0].title).toBe('two.test');
  expect(visits.at(-1).title).toBe('498');
  library().clearHistory();
  expect(storage.get('folyn:browser:history')).toBe('[]');
  expect(JSON.parse(storage.get('folyn:browser:bookmarks')!)).toEqual([{ title: 'two.test', url: 'https://two.test/' }]);
});

it('imports only safe unique HTML links and navigates in the current tab', async () => {
  home();
  more();
  select('从其他浏览器导入');
  const file = { text: async () => `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL>
    <DT><A HREF="https://www.example.org">Example &amp; News</A>
    <DT><A HREF="https://www.example.org/">duplicate</A>
    <DT><A HREF="javascript:alert(1)">bad</A>
    <DT><A HREF="https://asset.localhost/private">asset</A>
    <DT><A HREF="/private">relative</A></DL>` };
  fireEvent.change(screen.getByLabelText('选择 HTML 书签文件'), { target: { files: [file] } });
  await screen.findByText('Example & News');
  expect(library().bookmarks).toEqual([{ url: 'https://www.example.org/', title: 'Example & News' }]);
  select(/^Example & News/);
  expect(editor().tabs.map(tab => tab.path)).toEqual(['https://www.example.org/']);
});

it('pairs downloads by view, discards completed URLs, and displays the result via Option+Cmd+L', async () => {
  home();
  const url = 'https://files.test/doc';
  recordDownload({ label: 'a', url, name: 'doc.txt' });
  recordDownload({ label: 'b', url, name: 'another.txt' });
  recordDownload({ label: 'a', url, success: true });
  expect(useDownloads.getState().items[1]).toEqual({ name: 'doc.txt', success: true });
  fireEvent.keyDown(document, { key: '¬', code: 'KeyL', metaKey: true, altKey: true });
  expect(screen.getByText('doc.txt')).toBeTruthy();
  expect(screen.getByText('已完成')).toBeTruthy();
  expect(screen.getByText('下载中')).toBeTruthy();
  act(() => recordDownload({ label: 'b', url, success: false }));
  expect(screen.getByText('下载失败')).toBeTruthy();
  select('打开下载文件夹');
  await waitFor(() => expect(openPath).toHaveBeenCalledWith('/test/Downloads'));
});

it('opens the native popup and its shortcuts without hiding or replacing the page', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 700, 500));
  const url = 'https://one.test/';
  editor().openWebTab(url);
  const id = editor().activeTabId!;
  const label = 'wv-test';
  webviewCache.set(id, { label, url });
  render(<WebViewer content="" tabId={id} filePath={url} onSave={vi.fn()} onChange={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('set_browser_menu', expect.objectContaining({ labels: expect.any(Array) })));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('set_webview_position', expect.objectContaining({ label })));
  vi.mocked(invoke).mockClear();
  let dismiss!: () => void;
  native.popup.mockImplementationOnce(() => new Promise<void>(resolve => { dismiss = resolve; }));
  more();
  await waitFor(() => expect(native.popup).toHaveBeenCalledTimes(1));
  const root = native.create.mock.calls[0][0].items;
  expect(root.filter(row => row.text).map(row => row.text)).toEqual([
    '新标签页', '重新打开关闭的标签页', '历史记录', '下载内容', '书签', '从其他浏览器导入',
  ]);
  const loaded = 'webview://load-finished';
  const finish = vi.mocked(listen).mock.calls.filter(([name]) => name === loaded).at(-1)![1];
  await act(async () => { await finish({ event: loaded, id: 1, payload: { label, url } }); });
  expect(invoke).toHaveBeenCalledWith('set_webview_position', expect.objectContaining({ label }));
  expect(native.close).not.toHaveBeenCalled();
  dismiss();
  await waitFor(() => expect(native.close).toHaveBeenCalledOnce());
  root.find(row => row.text === '书签')!.items![0].action!();
  expect(library().bookmarks[0]?.url).toBe(url);
  const event = 'webview://shortcut';
  const shortcut = vi.mocked(listen).mock.calls.filter(([name]) => name === event).at(-1)![1];
  act(() => shortcut({ event, id: 1, payload: 'history' }));
  await waitFor(() => expect(native.popup).toHaveBeenCalledTimes(2));
  expect(native.create.mock.calls[1][0].items[0].text).toBe('one.test/');
  for (const command of ['hide_all_webviews', 'create_webview', 'close_webview']) {
    expect(invoke).not.toHaveBeenCalledWith(command, expect.anything());
  }
  expect(webviewCache.get(id)?.label).toBe(label);
});

function stubChromeDialog() {
  const proto = HTMLDialogElement.prototype;
  const { showModal, close } = proto;
  proto.showModal = function () { this.setAttribute('open', ''); };
  proto.close = function () { this.removeAttribute('open'); };
  onTestFinished(() => {
    if (showModal) proto.showModal = showModal;
    else Reflect.deleteProperty(proto, 'showModal');
    if (close) proto.close = close;
    else Reflect.deleteProperty(proto, 'close');
  });
}

it('centers home content and imports bookmarks through the Chrome dialog', async () => {
  stubChromeDialog();
  home();
  const search = screen.getByLabelText('搜索或输入网址');
  const column = search.closest('form')!.parentElement!;
  expect(column.classList.contains('max-w-[592px]')).toBe(true);
  expect(column.classList.contains('mx-auto')).toBe(true);
  expect(column.contains(screen.getByLabelText('地址栏'))).toBe(false);
  expect(screen.queryByText('最近访问')).toBeNull();
  expect(screen.getByRole('heading', { name: '把 Chrome 搬进来' })).toBeTruthy();

  const open = () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
  };
  open();
  let modal = screen.getByRole<HTMLDialogElement>('dialog', { name: '把 Google Chrome 搬进来' });
  await within(modal).findByText('未找到有可导入数据的 Chrome 配置档案。');
  fireEvent.keyDown(modal, { key: 't', code: 'KeyT', metaKey: true });
  expect(editor().tabs).toHaveLength(1);
  fireEvent(modal, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();

  open();
  modal = screen.getByRole<HTMLDialogElement>('dialog');
  const button = (name: string) => within(modal).getByRole<HTMLButtonElement>('button', { name });
  await within(modal).findByText('未找到有可导入数据的 Chrome 配置档案。');
  fireEvent.click(button('下一步'));
  expect(button('下一步').disabled).toBe(true);
  expect(within(modal).queryByRole('checkbox', { name: /Cookie/ })).toBeNull();
  const bookmarkFile = {
    name: 'bookmarks.html',
    text: async () => '<a href="https://example.org/">Example</a>',
  };
  fireEvent.change(within(modal).getByLabelText('选择 HTML 书签文件'), { target: { files: [bookmarkFile] } });
  fireEvent.click(button('下一步'));
  fireEvent.click(button('导入'));
  await within(modal).findByText('已导入 1 个新书签');
  expect(library().bookmarks).toEqual([{ url: 'https://example.org/', title: 'Example' }]);
  fireEvent.click(button('完成'));
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Google 搜索' }));
  expect(editor().tabs[0].path).toBe('https://www.google.com/');
});

it('imports only the selected local Chrome profile on confirmation', async () => {
  stubChromeDialog();
  home();
  library().bookmark('https://example.org/');
  vi.mocked(invoke).mockResolvedValueOnce([
    { id: 'Default', name: 'Personal', lastUsed: true, hasBookmarks: true, hasCookies: true },
    { id: 'Profile 2', name: 'Work', lastUsed: false, hasBookmarks: true, hasCookies: true },
  ]);
  fireEvent.click(screen.getByRole('button', { name: '开始' }));
  const modal = within(screen.getByRole('dialog'));
  const personal = await modal.findByRole<HTMLInputElement>('radio', { name: /Personal/ });
  expect(personal.checked).toBe(true);
  fireEvent.click(modal.getByRole('radio', { name: /Work/ }));
  fireEvent.click(modal.getByRole('button', { name: '下一步' }));
  expect(modal.getByRole<HTMLInputElement>('checkbox', { name: '书签' }).checked).toBe(true);
  expect(modal.getByRole<HTMLInputElement>('checkbox', { name: 'Cookie（网站登录状态）' }).checked).toBe(false);
  fireEvent.click(modal.getByRole('button', { name: '下一步' }));
  expect(invoke).not.toHaveBeenCalledWith('read_chrome_bookmarks', expect.anything());
  vi.mocked(invoke).mockResolvedValueOnce([
    { url: 'https://example.org/', title: 'Duplicate' },
    { url: 'javascript:bad', title: 'Invalid' },
    { url: 'https://work.example/', title: 'Project' },
  ]);
  fireEvent.click(modal.getByRole('button', { name: '导入' }));
  await modal.findByText('已导入 1 个新书签');
  expect(invoke).toHaveBeenCalledWith('read_chrome_bookmarks', { profileId: 'Profile 2' });
  expect(invoke).not.toHaveBeenCalledWith('import_chrome_profile_cookies', expect.anything());
  expect(library().bookmarks.map(bookmark => bookmark.url)).toEqual(['https://example.org/', 'https://work.example/']);
  fireEvent.click(modal.getByRole('button', { name: '完成' }));
  more();
  select('书签');
  expect(screen.getByRole('menuitem', { name: /^Project/ })).toBeTruthy();
});

it('can import only cookies from the selected local profile after confirmation', async () => {
  stubChromeDialog();
  home();
  vi.mocked(invoke).mockResolvedValueOnce([
    { id: 'Default', name: 'Personal', lastUsed: true, hasBookmarks: true, hasCookies: true },
    { id: 'Profile 2', name: 'Work', lastUsed: false, hasBookmarks: false, hasCookies: true },
  ]);
  fireEvent.click(screen.getByRole('button', { name: '开始' }));
  const modal = within(screen.getByRole('dialog'));
  fireEvent.click(await modal.findByRole('radio', { name: /Work/ }));
  const next = () => modal.getByRole<HTMLButtonElement>('button', { name: '下一步' });
  fireEvent.click(next());
  expect(next().disabled).toBe(true);
  expect(modal.queryByRole('checkbox', { name: '书签' })).toBeNull();
  fireEvent.click(modal.getByRole('checkbox', { name: 'Cookie（网站登录状态）' }));
  fireEvent.click(next());
  expect(modal.getByText('Work')).toBeTruthy();
  expect(modal.getByText('Cookie（网站登录状态）')).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith('import_chrome_profile_cookies', expect.anything());
  vi.mocked(invoke).mockResolvedValueOnce({ applied: 3, unchanged: 1, skipped: 2 });
  fireEvent.click(modal.getByRole('button', { name: '导入' }));
  await modal.findByText('已写入 3 个 Cookie');
  expect(modal.getByText('1 个 Cookie 已存在')).toBeTruthy();
  expect(modal.getByText('已跳过 2 个 Cookie')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('import_chrome_profile_cookies', { profileId: 'Profile 2' });
  expect(invoke).not.toHaveBeenCalledWith('read_chrome_bookmarks', expect.anything());
});

it('reports cookie authorization failure separately from successful bookmark import', async () => {
  stubChromeDialog();
  home();
  vi.mocked(invoke).mockResolvedValueOnce([
    { id: 'Default', name: 'Personal', lastUsed: true, hasBookmarks: true, hasCookies: true },
  ]);
  fireEvent.click(screen.getByRole('button', { name: '开始' }));
  const modal = within(screen.getByRole('dialog'));
  await modal.findByRole('radio', { name: /Personal/ });
  fireEvent.click(modal.getByRole('button', { name: '下一步' }));
  fireEvent.click(modal.getByRole('checkbox', { name: 'Cookie（网站登录状态）' }));
  fireEvent.click(modal.getByRole('button', { name: '下一步' }));
  vi.mocked(invoke)
    .mockResolvedValueOnce([{ url: 'https://example.org/', title: 'Example' }])
    .mockRejectedValueOnce('Keychain access denied');
  fireEvent.click(modal.getByRole('button', { name: '导入' }));
  await modal.findByText(/无法导入所选 Chrome 档案的 Cookie/);
  expect(modal.getByText('已导入 1 个新书签')).toBeTruthy();
  expect(library().bookmarks).toHaveLength(1);
});

it('opens a real recent visit in the same tab', () => {
  library().visit('https://www.google.com/search?q=folyn');
  home();
  expect(screen.getByText('最近访问')).toBeTruthy();
  fireEvent.click(screen.getByText('folyn - Google 搜索'));
  expect(editor().tabs.map(tab => tab.path)).toEqual(['https://www.google.com/search?q=folyn']);
});

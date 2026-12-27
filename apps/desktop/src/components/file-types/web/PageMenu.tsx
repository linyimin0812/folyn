import { useCallback, useEffect, useRef } from 'react';
import { EllipsisVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { listen } from '@tauri-apps/api/event';
import type { MenuOptions } from '@tauri-apps/api/menu';
import { invoke } from '@/services/tauriInvoke';
import { openBrowserTab } from '@/services/editorIoService';
import { useEditorStore } from '@/store/editorStore';
import { useToastStore } from '@/store/toastStore';
import { isMacPlatform } from '@/utils/shellSidecar';
import { openDownloadsFolder, useDownloads } from './browserDownloads';
import { useBrowserLibrary } from './browserLibrary';

type Section = 'more' | 'history' | 'bookmarks' | 'downloads';
type Items = NonNullable<MenuOptions['items']>;

interface PageMenuProps {
  tabId: string;
  url?: string;
  onNavigate: (url: string) => void;
  onImportChrome?: () => void;
  titlebarOverlap: () => Promise<number>;
}

// Native children always paint above the host DOM. Use an OS popup over the
// live page, including for keyboard shortcuts, without touching its bounds.
export function PageMenu({ tabId, url, onNavigate, onImportChrome, titlebarOverlap }: PageMenuProps) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  const active = useEditorStore(s => s.activeTabId === tabId);
  const mac = isMacPlatform();
  const page = useRef({ url, onNavigate, onImportChrome });
  page.current = { url, onNavigate, onImportChrome };

  const show = useCallback(async function popup(section: Section, offset = 0) {
    const current = () => button.current && useEditorStore.getState().activeTabId === tabId;
    try {
      const [{ Menu }, { LogicalPosition }, overlap] = await Promise.all([
        import('@tauri-apps/api/menu'), import('@tauri-apps/api/dpi'), titlebarOverlap(),
      ]);
      if (!current()) return;
      const { url, onImportChrome } = page.current;
      const library = useBrowserLibrary.getState();
      const downloads = useDownloads.getState().items;
      const separator = { item: 'Separator' as const };
      // Reuse action IDs across popups so Tauri's menu channel table stays bounded.
      function item(id: string, text: string, run: () => void) {
        return { id: 'page-menu-' + id, text, action: () => { if (current()) run(); } };
      }
      async function importBookmarks() {
        try {
          const { open } = await import('@tauri-apps/plugin-dialog');
          const file = await open({ directory: false, multiple: false, filters: [{ name: 'HTML', extensions: ['html', 'htm'] }] });
          if (!file) return;
          const { readTextFile } = await import('@tauri-apps/plugin-fs');
          const count = library.importBookmarks(await readTextFile(file));
          useToastStore.getState().push(t('browser:importedBookmarks', { count }));
        } catch {
          useToastStore.getState().push(t('browser:importFailed'));
        }
      }
      function links(kind: 'history' | 'bookmarks'): Items {
        const items: Items = [];
        if (kind === 'bookmarks' && url) {
          const saved = library.bookmarks.some(link => link.url === url);
          items.push(item('star', t(saved ? 'browser:removeBookmark' : 'browser:addBookmark'),
            () => saved ? library.remove(kind, url) : library.bookmark(url)), separator);
        }
        const all = library[kind];
        if (!all.length) {
          items.push({ text: t(kind === 'history' ? 'browser:noHistory' : 'browser:noBookmarks'), enabled: false });
          return items;
        }
        const entries = all.slice(offset, offset + 30);
        const text = (link: typeof all[number]) => {
          const address = link.url.replace(/^https?:\/\//, '');
          return (link.title === new URL(link.url).host ? address : link.title).slice(0, 85);
        };
        entries.forEach((link, i) => items.push(item(kind + i, text(link), () => page.current.onNavigate(link.url))));
        if (all.length > offset + 30) {
          items.push(item(kind + '-next', t('browser:more') + '…', () => void popup(kind, offset + 30)));
        }
        items.push(separator, { text: t('common:common.delete'), items: entries.map((link, i) =>
          item(kind + '-remove-' + i, text(link), () => library.remove(kind, link.url))) });
        if (kind === 'history') items.push(item('clear', t('browser:clearHistory'), library.clearHistory));
        return items;
      }
      const files: Items = [item('folder', t('browser:openDownloads'), openDownloadsFolder), separator];
      if (!downloads.length) files.push({ text: t('browser:noDownloads'), enabled: false });
      for (const file of downloads) {
        const status = t(file.pending ? 'browser:downloading' : file.success ? 'browser:downloaded' : 'browser:downloadFailed');
        files.push({ text: file.name + '  ·  ' + status, enabled: false });
      }
      const imports: Items = [item('import', t('browser:importBookmarks'), importBookmarks)];
      if (onImportChrome) imports.push(item('chrome', t('browser:importCookies'), onImportChrome));
      const items: Items = section === 'downloads' ? files : section !== 'more' ? links(section) : [
        { ...item('new', t('browser:newTab'), openBrowserTab), accelerator: 'CmdOrCtrl+T', icon: mac ? 'Add' : undefined },
        { ...item('reopen', t('browser:reopen'), () => useEditorStore.getState().reopenWebTab()),
          enabled: useEditorStore.getState().closedWebTabs.length > 0, accelerator: 'CmdOrCtrl+Shift+T', icon: mac ? 'Refresh' : undefined },
        separator,
        { text: t('browser:history'), items: links('history') },
        { text: t('browser:downloads'), items: files },
        { text: t('browser:bookmarks'), items: links('bookmarks') },
        separator,
        { text: t('browser:importBrowser'), items: imports },
      ];
      const menu = await Menu.new({ items });
      try {
        if (!current()) return;
        const rect = button.current!.getBoundingClientRect();
        await menu.popup(new LogicalPosition(Math.max(0, rect.right - 240), rect.bottom + overlap + 2));
      } finally {
        await menu.close();
      }
    } catch (error) {
      console.warn('Browser popup failed', error);
      useToastStore.getState().push(t('browser:menuFailed'));
    }
  }, [mac, t, tabId, titlebarOverlap]);

  const ready = !!url;
  useEffect(() => {
    if (!active || !ready || !mac) return;
    const labels = [t('browser:browser'), t('browser:newTab'), t('browser:reopen'), t('browser:history'), t('browser:downloads')];
    const listener = listen<string>('webview://shortcut', ({ payload }) => {
      if (useEditorStore.getState().activeTabId !== tabId) return;
      if (payload === 'new') openBrowserTab();
      if (payload === 'reopen') useEditorStore.getState().reopenWebTab();
      if (payload === 'history' || payload === 'downloads') void show(payload);
    }).catch(() => undefined);
    void invoke('set_browser_menu', { labels }).catch(error => console.warn('Browser menu unavailable', error));
    return () => {
      void listener.then(unlisten => unlisten?.());
      void invoke('set_browser_menu', { labels: null }).catch(() => {});
    };
  }, [active, mac, ready, show, t, tabId]);

  useEffect(() => {
    if (!active) return;
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.shiftKey || !(mac ? e.metaKey : e.ctrlKey)) return;
      const key = e.code || 'Key' + e.key.toUpperCase();
      if (key === (mac ? 'KeyY' : 'KeyH') && !e.altKey) void show('history');
      else if (key === (mac ? 'KeyL' : 'KeyJ') && e.altKey === mac) void show('downloads');
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    document.addEventListener('keydown', keydown, true);
    return () => document.removeEventListener('keydown', keydown, true);
  }, [active, mac, show]);

  return (
    <button type="button" ref={button} aria-haspopup="menu" aria-label={t('browser:more')} title={t('browser:more')}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-t2 hover:bg-hov" onClick={() => void show('more')}>
      <EllipsisVertical size={17} />
    </button>
  );
}

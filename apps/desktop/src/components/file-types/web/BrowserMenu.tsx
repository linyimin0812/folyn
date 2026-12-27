import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDownToLine, BookMarked, ChevronLeft, ChevronRight, EllipsisVertical,
  FolderOpen, History, Import, Plus, RotateCcw, Trash2, X, type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openBrowserTab } from '@/services/editorIoService';
import { useEditorStore } from '@/store/editorStore';
import { useToastStore } from '@/store/toastStore';
import { isMacPlatform } from '@/utils/shellSidecar';
import { openDownloadsFolder, useDownloads } from './browserDownloads';
import { useBrowserLibrary } from './browserLibrary';

export type BrowserPanel = 'more' | 'history' | 'downloads' | 'bookmarks' | 'importBrowser';
interface BrowserMenuProps {
  tabId: string;
  panel: BrowserPanel | null;
  setPanel: (panel: BrowserPanel | null) => void;
  onNavigate: (url: string) => void;
}

function Row({ icon: Icon, children, hint, disabled, submenu, onClick }: {
  icon: LucideIcon;
  children: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  submenu?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick}
      aria-haspopup={submenu ? 'menu' : undefined}
      onKeyDown={submenu ? e => { if (e.key === 'ArrowRight') { e.preventDefault(); onClick(); } } : undefined}
      className="flex w-full min-h-8 items-center gap-2.5 rounded-md px-2 text-left text-[13px] text-t1 hover:bg-hov focus-visible:bg-hov disabled:opacity-45 disabled:hover:bg-transparent">
      <Icon size={15} className="shrink-0 text-t2" />
      <span className="flex-1">{children}</span>
      {hint && <span aria-hidden className="shrink-0 text-xs text-t3">{hint}</span>}
    </button>
  );
}

function Downloads() {
  const { t } = useTranslation();
  const items = useDownloads(s => s.items);
  return (
    <>
      <Row icon={FolderOpen} onClick={openDownloadsFolder}>{t('browser:openDownloads')}</Row>
      {!items.length && <p className="p-3 text-center text-xs text-t3">{t('browser:noDownloads')}</p>}
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-2 px-2 py-2 text-xs text-t2">
          <span className="flex-1 truncate" title={item.name}>{item.name}</span>
          <span className={item.success === false ? 'text-red' : 'text-t3'}>
            {t(item.pending ? 'browser:downloading' : item.success ? 'browser:downloaded' : 'browser:downloadFailed')}
          </span>
        </div>
      ))}
    </>
  );
}

function Links({ panel, onNavigate }: {
  panel: 'history' | 'bookmarks'; onNavigate: (url: string) => void;
}) {
  const { t } = useTranslation();
  const items = useBrowserLibrary(s => s[panel]);
  const [limit, setLimit] = useState(50);
  const { remove, clearHistory } = useBrowserLibrary.getState();
  return (
    <>
      {!items.length && <p className="p-3 text-center text-xs text-t3">{t(panel === 'bookmarks' ? 'browser:noBookmarks' : 'browser:noHistory')}</p>}
      {items.slice(0, limit).map(item => (
        <div key={item.url} className="flex items-center gap-1 rounded-md hover:bg-hov">
          <button type="button" role="menuitem" title={item.url} onClick={() => onNavigate(item.url)}
            className="flex min-w-0 flex-1 flex-col px-2 py-1.5 text-left text-[13px] text-t1">
            <span className="w-full truncate">{item.title}</span>
            <span className="w-full truncate text-[11px] text-t3">{item.url}</span>
          </button>
          <button type="button" role="menuitem" className="shrink-0 p-2 text-t3 hover:text-t1"
            onClick={() => remove(panel, item.url)} aria-label={t('browser:removeLink', { title: item.title })}>
            <X size={14} />
          </button>
        </div>
      ))}
      {items.length > limit && <Row icon={ChevronRight} onClick={() => setLimit(items.length)}>{t('browser:showAll')}</Row>}
      {panel === 'history' && items.length > 0 && <Row icon={Trash2} onClick={clearHistory}>{t('browser:clearHistory')}</Row>}
    </>
  );
}

export function BrowserMenu({ tabId, panel, setPanel, onNavigate }: BrowserMenuProps) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const canReopen = useEditorStore(s => s.closedWebTabs.length > 0);
  const active = useEditorStore(s => s.activeTabId === tabId);
  const open = active && panel !== null;
  const mac = isMacPlatform();

  function openTab(reopen: boolean) {
    setPanel(null);
    if (reopen) useEditorStore.getState().reopenWebTab();
    else openBrowserTab();
  }

  useLayoutEffect(() => {
    if (panel) {
      menu.current?.scrollTo?.(0, 0);
      menu.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    }
  }, [panel]);

  useEffect(() => {
    if (!active) {
      setPanel(null);
      return;
    }
    function outside(event: Event) {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setPanel(null);
    }
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || (e.target instanceof Element && e.target.closest('dialog[open]'))) return;
      if (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) {
        const key = e.code || 'Key' + e.key.toUpperCase();
        if (key === 'KeyT' && !e.altKey) openTab(e.shiftKey);
        else if (key === (mac ? 'KeyY' : 'KeyH') && !e.altKey && !e.shiftKey) setPanel('history');
        else if (key === (mac ? 'KeyL' : 'KeyJ') && e.altKey === mac && !e.shiftKey) setPanel('downloads');
        else return;
      } else if (!panel) return;
      else if (e.key === 'Escape') {
        setPanel(null);
        trigger.current?.focus();
      } else if (e.key === 'ArrowLeft' && panel !== 'more') setPanel('more');
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []);
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    }
    document.addEventListener('keydown', keydown, true);
    if (panel) {
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('focusin', outside);
    }
    return () => {
      document.removeEventListener('keydown', keydown, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [active, panel, mac, setPanel]);

  async function importFile(file: File) {
    try {
      const count = useBrowserLibrary.getState().importBookmarks(await file.text());
      useToastStore.getState().push(t('browser:importedBookmarks', { count }));
      setPanel('bookmarks');
    } catch {
      useToastStore.getState().push(t('browser:importFailed'));
    }
  }

  const separator = <div role="separator" className="mx-1 my-1 border-t border-brd" />;
  return (
    <>
      <button type="button" ref={trigger} aria-haspopup="menu" aria-expanded={open}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-t2 hover:bg-hov aria-expanded:bg-hov"
        aria-label={t('browser:more')} title={t('browser:more')} onClick={() => setPanel(open ? null : 'more')}>
        <EllipsisVertical size={17} />
      </button>
      <input hidden type="file" ref={picker} accept=".html,.htm,text/html" aria-label={t('browser:importBookmarks')}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void importFile(file);
        }} />
      {open && (
        <div ref={menu} role="menu" aria-label={t(`browser:${panel}`)}
          className={`absolute right-1 top-[34px] z-30 max-h-[calc(100%-40px)] max-w-[calc(100%-8px)] overflow-auto rounded-[10px] border border-brd bg-surf p-1.5 shadow-[0_8px_26px_rgba(0,0,0,.13)] ${panel === 'more' ? 'w-max min-w-[248px]' : 'w-[310px]'}`}>
          {panel === 'more' ? (
            <>
              <Row icon={Plus} hint={mac ? '⌘T' : 'Ctrl+T'} onClick={() => openTab(false)}>{t('browser:newTab')}</Row>
              <Row icon={RotateCcw} hint={mac ? '⇧⌘T' : 'Ctrl+Shift+T'} disabled={!canReopen} onClick={() => openTab(true)}>{t('browser:reopen')}</Row>
              {separator}
              <Row icon={History} hint={mac ? '⌘Y' : 'Ctrl+H'} onClick={() => setPanel('history')}>{t('browser:history')}</Row>
              <Row icon={ArrowDownToLine} hint={mac ? '⌥⌘L' : 'Ctrl+J'} onClick={() => setPanel('downloads')}>{t('browser:downloads')}</Row>
              <Row icon={BookMarked} submenu hint={<ChevronRight size={14} />} onClick={() => setPanel('bookmarks')}>{t('browser:bookmarks')}</Row>
              {separator}
              <Row icon={Import} onClick={() => setPanel('importBrowser')}>{t('browser:importBrowser')}</Row>
            </>
          ) : (
            <>
              <Row icon={ChevronLeft} onClick={() => setPanel('more')}>{t(`browser:${panel}`)}</Row>
              {separator}
              {panel === 'downloads' ? <Downloads /> : panel === 'importBrowser' ? (
                <>
                  <p className="px-2 py-1.5 text-xs leading-5 text-t3">{t('browser:importHint')}</p>
                  <Row icon={Import} onClick={() => picker.current?.click()}>{t('browser:importBookmarks')}</Row>
                </>
              ) : (
                <Links panel={panel} onNavigate={href => { setPanel(null); onNavigate(href); }} />
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

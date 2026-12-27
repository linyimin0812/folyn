import { useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Globe, RotateCw, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BrowserMenu, type BrowserPanel } from './BrowserMenu';
import { ChromeImportDialog } from './ChromeImportDialog';
import { useBrowserLibrary } from './browserLibrary';
import chromeIcon from '@/assets/chrome.svg';
import googleIcon from '@/assets/providers/gemini.svg';
import { useEditorStore } from '@/store/editorStore';
import { useToastStore } from '@/store/toastStore';
import { BROWSER_HOME_URL, resolveBrowserAddress } from '@/utils/browserAddress';

interface BrowserAddressProps {
  url?: string;
  prominent?: boolean;
  readOnly?: boolean;
  onNavigate: (url: string) => void;
}

export function BrowserAddress({ url = '', prominent, readOnly, onNavigate }: BrowserAddressProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const label = t(prominent ? 'browser:searchOrAddress' : 'browser:addressBar');
  const Icon = url ? Globe : Search;
  return (
    <form
      className={`flex items-center min-w-0 border border-brd transition-colors ${prominent
        ? 'w-full gap-3 h-11 rounded-full px-4 bg-panel focus-within:border-t4 shadow-[0_2px_6px_rgba(0,0,0,.06),0_14px_32px_rgba(0,0,0,.05)]'
        : 'flex-1 gap-2 h-[28px] rounded-full px-3 bg-bg focus-within:border-acc'}`}
      onSubmit={event => {
        event.preventDefault();
        if (readOnly || !(draft ?? url).trim()) return;
        const target = resolveBrowserAddress(draft ?? url);
        if (!target) {
          useToastStore.getState().push(t('browser:invalidAddress'));
          return;
        }
        setDraft(null);
        onNavigate(target);
      }}
    >
      <Icon className="shrink-0 text-t3" size={prominent ? 16 : 13} />
      <input
        aria-label={label}
        autoFocus={prominent}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        readOnly={readOnly}
        className={`flex-1 min-w-0 border-none outline-none bg-transparent text-t1 placeholder:text-t3 ${prominent ? 'text-[13px]' : 'text-xs'}`}
        placeholder={t('browser:searchOrAddress')}
        value={draft ?? url}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => { if (url) setDraft(null); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
      />
      {prominent && draft?.trim() && (
        <button type="submit" aria-label={t('browser:go')} className="flex size-7 items-center justify-center rounded-full bg-acc text-white">
          <ArrowRight size={16} />
        </button>
      )}
    </form>
  );
}

export function BrowserHome({ tabId }: { tabId: string }) {
  const { t } = useTranslation();
  const tabs = useEditorStore(s => s.tabs);
  const setActiveTab = useEditorStore(s => s.setActiveTab);
  const navigate = (url: string) => useEditorStore.getState().setWebTabUrl(tabId, url);
  const pages = tabs.filter(tab => tab.fileType === 'web' && tab.path !== BROWSER_HOME_URL);
  const [expanded, setExpanded] = useState(false);
  const history = useBrowserLibrary(s => s.history);
  const [menu, setMenu] = useState<BrowserPanel | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  return (
    <div className="relative flex flex-1 min-w-0 flex-col overflow-hidden bg-panel">
      <div className="flex items-center gap-3 border-b border-brd bg-panel py-1 px-3">
        <div className="flex items-center gap-3 text-t4" aria-hidden="true">
          <ChevronLeft size={15} /><ChevronRight size={15} /><RotateCw size={14} />
        </div>
        <BrowserAddress onNavigate={navigate} />
        <BrowserMenu tabId={tabId} onNavigate={navigate} panel={menu} setPanel={setMenu} />
      </div>
      <div className="flex-1 overflow-auto px-6 pb-8">
        <div className="mx-auto w-full max-w-[592px] pt-[clamp(36px,16vh,120px)]">
          <BrowserAddress prominent onNavigate={navigate} />
          <button type="button" onClick={() => navigate('https://www.google.com/')}
            className="mt-8 flex w-[94px] flex-col items-center gap-2 rounded-xl py-2 text-xs text-t1 hover:bg-hov">
            <span className="flex size-12 items-center justify-center rounded-full bg-bg">
              <img src={googleIcon} alt="" className="size-6 rounded-full bg-white p-0.5" />
            </span>
            {t('browser:googleSearch')}
          </button>
          <div className="mt-9 mb-2.5 flex items-center gap-1.5 px-1 text-[11px]">
            <span className={`size-1.5 rounded-full ${pages.length ? 'bg-acc' : 'bg-t4'}`} />
            <h2 className="m-0 flex-1 text-[11px] font-semibold text-t2">{t('browser:openPages')}</h2>
            <button type="button" disabled={!pages.length} aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)} className="flex items-center gap-1 px-1 text-t3 enabled:hover:text-t1">
              {t(expanded ? 'browser:collapse' : 'browser:showAll')}
              <ArrowRight size={12} className={expanded ? '-rotate-90' : ''} />
            </button>
          </div>
          {pages.length === 0 ? (
            <div className="rounded-xl border border-dashed border-brd px-4 py-3 text-[11px] leading-[18px] text-t3">{t('browser:noPages')}</div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-brd divide-y divide-brd">
              {(expanded ? pages : pages.slice(0, 4)).map(page => (
                <button key={page.id} type="button" onClick={() => setActiveTab(page.id)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left text-t2 hover:bg-hov">
                  <Globe size={16} className="shrink-0 text-t3" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px]">{page.name}</span>
                    {expanded && <span className="block truncate text-[11px] text-t3">{page.path}</span>}
                  </span>
                  <ArrowRight size={14} className="shrink-0 text-t3" />
                </button>
              ))}
            </div>
          )}
          <div className="mt-7 flex items-center gap-4 rounded-xl border border-brd bg-surf px-4 py-3.5">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-white shadow-sm">
              <img src={chromeIcon} alt="" className="size-6" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="m-0 text-[13px] font-semibold text-t1">{t('browser:bringChrome')}</h2>
              <p className="mt-1 text-[11px] leading-4 text-t3">{t('browser:bringChromeHint')}</p>
            </div>
            <button type="button" aria-haspopup="dialog" onClick={() => { setMenu(null); setImportOpen(true); }}
              className="shrink-0 rounded-lg bg-[#2955c5] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#2048ae]">
              {t('browser:startImport')}
            </button>
          </div>
          {history.length > 0 && (
            <section className="mt-7">
              <h2 className="mx-1 mb-1.5 text-[11px] font-semibold text-t2">{t('browser:recentVisits')}</h2>
              {history.slice(0, 5).map(item => {
                const page = new URL(item.url);
                const host = page.host.replace(/^www\./, '');
                const google = host === 'google.com';
                const query = google && page.searchParams.get('q');
                const title = google ? [query, t('browser:googleSearch')].filter(Boolean).join(' - ')
                  : item.title === page.host && page.pathname !== '/' ? page.pathname : item.title;
                return (
                  <button type="button" key={item.url} title={item.url} onClick={() => navigate(item.url)}
                    className="flex h-[30px] w-full items-center gap-2.5 rounded-md px-2 text-left text-xs text-t1 hover:bg-hov">
                    {google ? <img src={googleIcon} alt="" className="size-3.5" /> : <Globe size={14} className="shrink-0 text-t3" />}
                    <span className="flex-1 truncate">{title}</span>
                    <span className="max-w-[40%] truncate text-t3">{host}</span>
                  </button>
                );
              })}
            </section>
          )}
        </div>
      </div>
      {importOpen && <ChromeImportDialog onDismiss={() => setImportOpen(false)} />}
    </div>
  );
}

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Bookmark, Check, Cookie, FileUp, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import chromeIcon from '@/assets/chrome.svg';
import { invoke } from '@/services/tauriInvoke';
import { useBrowserLibrary, type BrowserLink } from './browserLibrary';

interface ChromeProfile {
  id: string;
  name: string;
  lastUsed: boolean;
  hasBookmarks: boolean;
  hasCookies: boolean;
}

interface CookieImportResult {
  applied: number;
  unchanged: number;
  skipped: number;
}

interface ImportResults {
  bookmarks?: number | 'failed';
  cookies?: CookieImportResult | 'failed';
}

const steps = ['source', 'content', 'import', 'done'] as const;
const primaryButton = 'min-w-24 rounded-lg bg-acc px-4 py-2 text-xs font-medium text-white enabled:hover:brightness-95 disabled:opacity-50';
const secondaryButton = 'rounded-lg px-3 py-2 text-xs text-t2 enabled:hover:bg-hov disabled:opacity-50';

export function ChromeImportDialog({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useTranslation('browser');
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<(typeof steps)[number]>('source');
  const [profiles, setProfiles] = useState<ChromeProfile[]>([]);
  const [source, setSource] = useState<{ kind: 'profile'; id: string } | { kind: 'html' } | null>(null);
  const [discovery, setDiscovery] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [file, setFile] = useState<File | null>(null);
  const [includeBookmarks, setIncludeBookmarks] = useState(true);
  const [includeCookies, setIncludeCookies] = useState(false);
  const [results, setResults] = useState<ImportResults>({});
  const [busy, setBusy] = useState(false);
  const activeStep = steps.indexOf(step);
  const profile = source?.kind === 'profile' ? profiles.find(item => item.id === source.id) : undefined;
  const sourceName = profile?.name ?? (source?.kind === 'html' ? file?.name : undefined);
  const importBookmarks = profile ? profile.hasBookmarks && includeBookmarks : source?.kind === 'html' && !!file;
  const importCookies = !!profile?.hasCookies && includeCookies;

  useEffect(() => {
    let active = true;
    void invoke<ChromeProfile[]>('list_chrome_profiles').then(items => {
      if (!active) return;
      setProfiles(items);
      setSource(previous => previous ?? (items[0] ? { kind: 'profile', id: items[0].id } : { kind: 'html' }));
      setDiscovery('ready');
    }).catch(() => {
      if (!active) return;
      setSource(previous => previous ?? { kind: 'html' });
      setDiscovery('failed');
    });
    return () => { active = false; };
  }, []);

  useLayoutEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => { modal?.close(); };
  }, []);

  useLayoutEffect(() => {
    heading.current?.focus();
  }, [step]);

  async function importSelection() {
    if (busy || (!importBookmarks && !importCookies)) return;
    setBusy(true);
    const next: ImportResults = {};
    if (importBookmarks) {
      try {
        const library = useBrowserLibrary.getState();
        next.bookmarks = profile
          ? library.mergeBookmarks(await invoke<BrowserLink[]>('read_chrome_bookmarks', { profileId: profile.id }))
          : library.importBookmarks(await file!.text());
      } catch {
        next.bookmarks = 'failed';
      }
    }
    if (importCookies && profile) {
      try {
        next.cookies = await invoke<CookieImportResult>('import_chrome_profile_cookies', {
          profileId: profile.id,
        });
      } catch {
        next.cookies = 'failed';
      }
    }
    setResults(next);
    setStep('done');
    setBusy(false);
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="fixed inset-0 m-auto h-[546px] max-h-[calc(100dvh-32px)] w-[640px] max-w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-brd bg-panel p-0 text-t1 shadow-[0_26px_72px_rgba(0,0,0,.28)] backdrop:bg-black/30"
      onCancel={event => {
        event.preventDefault();
        if (!busy) onDismiss();
      }}
      onKeyDown={event => event.stopPropagation()}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="shrink-0 bg-gradient-to-b from-acc/10 to-panel px-6 pb-5 pt-7 text-center">
          <div aria-hidden="true" className="mb-4 flex items-center justify-center gap-3 text-t3">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-white shadow-sm">
              <img className="size-7" src={chromeIcon} alt="" />
            </span>
            <ArrowRight size={16} />
            <img className="size-11 rounded-xl" src={`${import.meta.env.BASE_URL}folyn.svg`} alt="" />
          </div>
          <h2 id={titleId} className="text-xl font-semibold">{t('chromeDialog.title')}</h2>
          <p id={descriptionId} className="mx-auto mt-2 max-w-[440px] text-xs leading-relaxed text-t3">
            {t('chromeDialog.description')}
          </p>
        </header>

        <ol className="flex shrink-0 items-center gap-2 border-y border-brd bg-surf px-4 py-2.5 sm:px-7">
          {steps.map((name, index) => (
            <li key={name} aria-current={step === name ? 'step' : undefined}
              className={`flex min-w-0 flex-1 items-center gap-1.5 text-[11px] ${step === name ? 'font-semibold text-t1' : 'text-t3'}`}>
              <span className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${index <= activeStep ? 'border-acc bg-acc text-white' : 'border-brd'}`}>
                {index < activeStep ? <Check size={12} aria-hidden="true" /> : index + 1}
              </span>
              <span>{t(`chromeDialog.steps.${name}`)}</span>
              {index < steps.length - 1 && <span aria-hidden="true" className="hidden h-px min-w-1 flex-1 bg-brd sm:block" />}
            </li>
          ))}
        </ol>

        <section className="min-h-0 flex-1 overflow-auto px-5 py-4 sm:px-7">
          <h3 ref={heading} tabIndex={-1} className="mb-3 text-[13px] font-semibold outline-none">
            {t(step === 'content' && profile ? 'chromeDialog.contentHeading' : `chromeDialog.headings.${step}`)}
          </h3>
          {step === 'source' && (
            <fieldset className="space-y-2" aria-label={t('chromeDialog.headings.source')}>
              {discovery === 'loading' && <p role="status" className="text-xs text-t3">{t('chromeDialog.loadingProfiles')}</p>}
              {discovery === 'failed' && <p role="status" className="text-xs text-t3">{t('chromeDialog.profileSearchFailed')}</p>}
              {discovery === 'ready' && profiles.length === 0 && (
                <p className="text-xs text-t3">{t('chromeDialog.noProfiles')}</p>
              )}
              {profiles.map(item => {
                const selected = profile?.id === item.id;
                return (
                  <label key={item.id}
                    className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 focus-within:outline focus-within:outline-2 focus-within:outline-acc ${selected ? 'border-acc bg-acc/5' : 'border-brd hover:bg-hov'}`}>
                    <input className="sr-only" type="radio" name={titleId} checked={selected}
                      onChange={() => {
                        setSource({ kind: 'profile', id: item.id });
                        setIncludeBookmarks(true);
                        setIncludeCookies(false);
                      }} />
                    <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-surf text-t3">
                      <UserRound size={18} aria-hidden="true" />
                      <img className="absolute -bottom-0.5 -right-0.5 size-4 rounded-full bg-white p-0.5" src={chromeIcon} alt="" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{item.name}</span>
                      <span className="mt-0.5 block truncate text-xs text-t3">Google Chrome · {item.id}</span>
                    </span>
                    {item.lastUsed && (
                      <span className="shrink-0 rounded-full bg-acc/10 px-2 py-1 text-[10px] text-acc">{t('chromeDialog.lastUsed')}</span>
                    )}
                    {selected && <Check size={16} className="shrink-0 text-acc" aria-hidden="true" />}
                  </label>
                );
              })}
              <label className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 focus-within:outline focus-within:outline-2 focus-within:outline-acc ${source?.kind === 'html' ? 'border-acc bg-acc/5' : 'border-brd hover:bg-hov'}`}>
                <input className="sr-only" type="radio" name={titleId} checked={source?.kind === 'html'}
                  onChange={() => setSource({ kind: 'html' })} />
                <FileUp size={18} className="shrink-0 text-t3" aria-hidden="true" />
                <span className="text-xs">{t('chromeDialog.htmlSource')}</span>
                {source?.kind === 'html' && <Check size={16} className="ml-auto shrink-0 text-acc" aria-hidden="true" />}
              </label>
            </fieldset>
          )}
          {step === 'content' && profile && (
            <fieldset className="space-y-2" aria-label={t('chromeDialog.contentHeading')}>
              {profile.hasBookmarks && (
                <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-brd bg-surf px-3 py-3">
                  <Bookmark size={16} className="shrink-0 text-t3" aria-hidden="true" />
                  <span className="flex-1 text-xs font-medium">{t('bookmarks')}</span>
                  <input type="checkbox" className="size-4 shrink-0 accent-acc" checked={includeBookmarks}
                    onChange={event => setIncludeBookmarks(event.target.checked)} />
                </label>
              )}
              {profile.hasCookies && (
                <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-brd bg-surf px-3 py-3">
                  <Cookie size={16} className="shrink-0 text-t3" aria-hidden="true" />
                  <span className="flex-1">
                    <span className="block text-xs font-medium">{t('chromeDialog.cookies')}</span>
                    <span id={`${descriptionId}-cookies`} className="mt-1 block text-xs leading-relaxed text-t3">
                      {t('chromeDialog.cookiesHint')}
                    </span>
                  </span>
                  <input type="checkbox" className="size-4 shrink-0 accent-acc" checked={includeCookies}
                    aria-label={t('chromeDialog.cookies')} aria-describedby={`${descriptionId}-cookies`}
                    onChange={event => setIncludeCookies(event.target.checked)} />
                </label>
              )}
            </fieldset>
          )}
          {step === 'content' && source?.kind === 'html' && (
            <>
              <p className="mb-3 text-xs leading-relaxed text-t3">{t('chromeDialog.exportHint')}</p>
              <input ref={picker} type="file" hidden accept=".html,.htm,text/html" aria-label={t('importBookmarks')}
                onChange={event => {
                  const nextFile = event.target.files?.[0];
                  if (nextFile) setFile(nextFile);
                  event.target.value = '';
                }} />
              <button type="button" onClick={() => picker.current?.click()}
                className="flex w-full items-center gap-2 rounded-lg border border-brd px-3 py-3 text-left text-xs hover:bg-hov">
                <FileUp size={16} className="shrink-0 text-t3" />
                <span className="truncate">{t('importBookmarks')}</span>
              </button>
              {file && <p className="mt-2 break-words text-xs text-t2">{file.name}</p>}
            </>
          )}
          {step === 'import' && (
            <div className="space-y-2 rounded-lg border border-brd bg-surf px-3 py-3 text-xs">
              <p className="break-words font-medium">{sourceName}</p>
              {importBookmarks && (
                <p className="flex items-center gap-2 text-t2">
                  <Bookmark size={16} className="shrink-0 text-t3" aria-hidden="true" />{t('bookmarks')}
                </p>
              )}
              {importCookies && (
                <p className="flex items-center gap-2 text-t2">
                  <Cookie size={16} className="shrink-0 text-t3" aria-hidden="true" />{t('chromeDialog.cookies')}
                </p>
              )}
            </div>
          )}
          {step === 'done' && (
            <div role="status" className="space-y-2 text-xs text-t2">
              {results.bookmarks === 'failed' ? (
                <p className="text-red">{t(profile ? 'chromeDialog.profileImportFailed' : 'importFailed')}</p>
              ) : results.bookmarks !== undefined && <p>{t('importedBookmarks', { count: results.bookmarks })}</p>}
              {results.cookies === 'failed' ? (
                <p className="text-red">{t('chromeDialog.cookiesFailed')}</p>
              ) : results.cookies && (
                <>
                  <p>{t('chromeDialog.cookiesImported', { count: results.cookies.applied })}</p>
                  {results.cookies.unchanged > 0 && (
                    <p>{t('chromeDialog.cookiesUnchanged', { count: results.cookies.unchanged })}</p>
                  )}
                  {results.cookies.skipped > 0 && (
                    <p>{t('chromeDialog.cookiesSkipped', { count: results.cookies.skipped })}</p>
                  )}
                </>
              )}
            </div>
          )}
        </section>

        <footer className="flex shrink-0 items-center justify-between px-5 pb-5 pt-3 sm:px-7">
          {step === 'source' ? (
            <button type="button" className={secondaryButton} onClick={onDismiss}>{t('chromeDialog.later')}</button>
          ) : step === 'done' ? <span /> : (
            <button type="button" className={secondaryButton} disabled={busy}
              onClick={() => setStep(step === 'content' ? 'source' : 'content')}>
              {t('chromeDialog.back')}
            </button>
          )}
          {step === 'done' ? (
            <button type="button" className={primaryButton} onClick={onDismiss}>{t('chromeDialog.steps.done')}</button>
          ) : step === 'import' ? (
            <button type="button" className={primaryButton} disabled={busy} onClick={() => void importSelection()}>
              {t(busy ? 'syncingChrome' : 'importLabel')}
            </button>
          ) : (
            <button type="button" className={primaryButton} disabled={!source || (step === 'content' && !importBookmarks && !importCookies)}
              onClick={() => setStep(step === 'source' ? 'content' : 'import')}>
              {t('chromeDialog.next')}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
}

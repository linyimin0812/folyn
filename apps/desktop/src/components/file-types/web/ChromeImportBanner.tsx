import { useTranslation } from 'react-i18next';
import chromeIcon from '@/assets/chrome.svg';
import { useChromeImportStore } from './chromeImportStore';

interface ChromeImportBannerProps {
  ready: boolean;
  onImport: () => void;
}

export function ChromeImportBanner({ ready, onImport }: ChromeImportBannerProps) {
  const { t } = useTranslation();
  const busy = useChromeImportStore((s) => s.busy);
  const error = useChromeImportStore((s) => s.error);
  const dismiss = useChromeImportStore((s) => s.dismiss);

  return (
    <div
      role="group"
      aria-label={t('browser:importData')}
      className="flex shrink-0 items-center gap-3 border-b border-brd bg-panel px-[10px] py-[8px]"
    >
      <img src={chromeIcon} alt="" className="h-[24px] w-[24px] shrink-0" />
      <div className="min-w-0 flex-1 break-words">
        <div className="text-[13px] font-semibold leading-[18px] text-t1">{t('browser:importData')}</div>
        {error !== null ? (
          <div role="alert" className="text-[12px] leading-[17px] text-red">
            {t('browser:syncChromeFailed', { error })}
          </div>
        ) : (
          <div className="text-[12px] leading-[17px] text-t3">{t('browser:importCookiesHint')}</div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          className="flex h-[34px] items-center gap-1.5 rounded-full border border-brd bg-panel px-[12px] text-[13px] font-semibold text-t1 shadow-[0_3px_14px_rgba(0,0,0,0.05)] hover:bg-hov disabled:cursor-default disabled:opacity-60"
          disabled={!ready || busy}
          aria-busy={busy}
          onClick={onImport}
        >
          {busy && <span className="h-3 w-3 animate-spin rounded-full border border-brd border-t-t1" />}
          {busy ? t('browser:syncingChrome') : t('browser:importLabel')}
        </button>
        <button
          type="button"
          className="flex h-[34px] w-[34px] items-center justify-center rounded-full border border-brd bg-panel text-t1 shadow-[0_3px_14px_rgba(0,0,0,0.05)] hover:bg-hov disabled:opacity-60"
          aria-label={t('common:common.close')}
          disabled={busy}
          onClick={dismiss}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { Globe, Sparkles, SquareArrowOutUpRight } from 'lucide-react';
import { openBrowserTab, openExternalFile } from '@/services/editorIoService';
import { openExampleDoc } from './exampleDoc';

/** Empty state for the Files work area (PRD 11-28-editor-empty-open-and-demo).
 *  The browser button stays available here when the tab strip is absent.
 *
 *  Purely presentational: no store subscriptions, no props — the buttons call
 *  the shared services directly. Only mounted for `activePanel === 'files'`;
 *  every other panel keeps the plain-text empty state. */
export function WorkAreaEmptyState() {
  const { t } = useTranslation();
  return (
    <div className="flex-1 flex items-center justify-center select-none">
      <div className="flex flex-col items-center text-center">
        {/* Same public asset + BASE_URL reference as the Topbar logo. */}
        <img
          src={`${import.meta.env.BASE_URL}folyn.svg`}
          alt="Folyn"
          width={48}
          height={48}
          draggable={false}
          className="mb-[18px] rounded-[12px] pointer-events-none"
        />
        <div className="text-[15px] font-semibold text-t1 mb-1">
          {t('shell:workArea.empty.files')}
        </div>
        <div className="text-[13px] text-t3 mb-[26px]">
          {t('shell:workArea.empty.subtitle')}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 mb-[22px]">
          <button
            className="flex items-center gap-[7px] py-1.5 px-4 rounded-md text-[13px] font-medium cursor-pointer border border-acc font-ui transition-all duration-[140ms] bg-acc text-white hover:opacity-90"
            onClick={() => void openExternalFile()}
          >
            <SquareArrowOutUpRight size={14} />
            {t('shell:workArea.empty.openExternal')}
          </button>
          <button
            className="flex items-center gap-[7px] py-1.5 px-4 rounded-md text-[13px] font-medium cursor-pointer border border-brd bg-panel text-t2 font-ui hover:bg-hov hover:text-t1"
            onClick={openBrowserTab}
          >
            <Globe size={14} />
            {t('browser:newBrowserTab')}
          </button>
          <button
            className="flex items-center gap-[7px] py-1.5 px-4 rounded-md text-[13px] font-medium cursor-pointer border border-brd bg-panel text-t2 font-ui transition-all duration-[140ms] hover:bg-hov hover:text-t1"
            onClick={() => void openExampleDoc()}
          >
            <Sparkles size={14} />
            {t('shell:workArea.empty.tryExample')}
          </button>
        </div>
        <div className="flex items-center gap-[10px] text-[12px] text-t3">
          <span>{t('shell:workArea.empty.hintDrag')}</span>
          <span aria-hidden="true" className="w-[3px] h-[3px] rounded-full bg-t4" />
          <span>{t('shell:workArea.empty.hintPalette')}</span>
        </div>
      </div>
    </div>
  );
}

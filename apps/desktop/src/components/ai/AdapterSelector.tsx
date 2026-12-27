import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { listAdapters } from '@folyn/cli-adapter';
import { ADAPTER_ICON } from './adapterIcons';

const adapters = listAdapters();

interface AdapterSelectorProps {
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
}

export function AdapterSelector({ value, onChange, disabled }: AdapterSelectorProps) {
  const { t } = useTranslation();
  const paths = useAiConfigStore(s => s.cliPaths);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // No choice to make — don't render.
  if (adapters.length < 2) return null;

  const current = adapters.find((a) => a.id === value);

  return (
    <div className="relative" ref={ref}>
      <button
        className="px-1.5 h-7 flex items-center gap-1 rounded text-[11px] cursor-pointer border-none transition-all duration-[120ms] bg-transparent text-t3 hover:bg-hov hover:text-t1 disabled:opacity-40 disabled:cursor-not-allowed"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        title={current?.displayName} aria-expanded={open}
      >
        {current ? <img src={ADAPTER_ICON[current.id]} alt={current.displayName} className="w-4 h-4" /> : 'CLI'}
      </button>
      {open && !disabled && (
        <div className="absolute bottom-full left-0 mb-1 min-w-[120px] bg-panel border border-brd rounded-md shadow-[0_4px_16px_rgba(0,0,0,.12)] z-[100] py-0.5">
          {adapters.map((a) => {
            const active = a.id === value;
            return (
              <button type="button"
                key={a.id}
                className={`w-full border-none bg-transparent flex items-center gap-1.5 py-1.5 px-3 text-[12px] cursor-pointer whitespace-nowrap ${active ? 'bg-accdim text-acc font-semibold' : 'text-t2 hover:bg-hov hover:text-t1'}`}
                title={paths[a.id] || a.executable}
                onClick={() => { onChange(a.id); setOpen(false); }}
              >
                <img src={ADAPTER_ICON[a.id]} alt="" className="w-4 h-4" />
                <span>{a.displayName}</span>
                {!paths[a.id]?.trim() && <span className="ml-auto text-t3 text-[10px]">{t('ai:cliPath.bannerText')}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

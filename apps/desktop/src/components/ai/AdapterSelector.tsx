import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Terminal } from 'lucide-react';
import { supportsAsk } from '@folyn/cli-adapter';
import { surfaceFor } from '@/services/agentCatalog';
import { useAgents } from '@/services/agentRuntime';
import { AgentIcon } from './AgentIcon';

interface AdapterSelectorProps {
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
  ask?: boolean;
}

export function AdapterSelector({ value, onChange, disabled, ask }: AdapterSelectorProps) {
  const { t } = useTranslation();
  const { list, resolve, settings } = useAgents();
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

  const current = list.find(a => a.id === value);
  return (
    <div className="relative" ref={ref} onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
      <button type="button"
        className="px-1.5 h-7 flex items-center gap-1 rounded text-[11px] text-t3 hover:bg-hov disabled:opacity-40"
        onClick={() => setOpen(v => !v)} disabled={disabled} title={current?.displayName}
        aria-label={current?.displayName ?? 'CLI'} aria-expanded={open}
      >
        {current ? <AgentIcon id={current.id} size={16} /> : 'CLI'}
      </button>
      {open && !disabled && (
        <div className="absolute bottom-full left-0 mb-1 min-w-[178px] max-h-[min(42vh,350px)] overflow-y-auto bg-panel border border-brd rounded-lg shadow-lg z-[100] p-1">
          {list.filter(a => !settings.preferences[a.id]?.hidden).map(a => {
            const terminal = surfaceFor(a, settings) === 'terminal';
            const blocked = ask && (terminal || !supportsAsk(a.id));
            const { path } = resolve(a);
            return (
              <button type="button" key={a.id} aria-label={a.displayName} disabled={blocked}
                className={`w-full rounded flex items-center gap-2 py-1.5 px-2 text-[12px] whitespace-nowrap disabled:opacity-50 ${a.id === value ? 'bg-accdim text-acc font-semibold' : 'text-t2 hover:bg-hov'}`}
                title={blocked ? t('settings:cli.askUnavailable') : path || a.executable}
                onClick={() => { onChange(a.id); setOpen(false); }}
              >
                <AgentIcon id={a.id} size={16} />
                <span>{a.displayName}</span>
                {terminal && <Terminal size={13} />}
                {!path && <span className="ml-auto text-t3 text-[10px]">{t('settings:cli.missing')}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

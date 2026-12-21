import type { ReactNode } from 'react';
import { CapabilityIcons } from '@/components/icons/capabilityIcons';
import type { Pair } from './PairSelector';

interface PairSelectorPanelProps {
  items: (Pair & { label: string; icon: ReactNode; capabilities?: readonly string[] })[];
  className?: string;
  value?: Pair | null;
  onPick?: (pair: Pair) => void;
  children?: ReactNode;
}

/** Also rendered as static markup for isolated extension tools. The option
 * index refers to the public pairs array returned in the same RPC response. */
export function PairSelectorPanel({ items, className, value, onPick, children }: PairSelectorPanelProps) {
  return (
    <div className={className} role="listbox" data-testid="pair-selector-panel">
      {children}
      {items.map(({ provider, model, label, icon, capabilities }, index) => {
        const active = value?.provider === provider && value.model === model;
        return (
          <div
            key={`${provider}:${model}`}
            role="option"
            data-index={index}
            aria-selected={active}
            className={`flex items-start gap-1.5 py-1.5 px-2 rounded-md cursor-pointer whitespace-nowrap transition-colors ${active ? 'bg-accdim text-acc' : 'text-t2 hover:bg-hov hover:text-t1'}`}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick?.({ provider, model });
            }}
          >
            {icon}
            <span data-part="label">
              <span className={`block text-[12px] leading-tight font-semibold ${active ? '' : 'text-t1'}`}>{label}</span>
              <span className="block text-[11px] leading-tight mt-0.5">{model}</span>
            </span>
            <span data-part="capabilities" className="ml-auto mt-[1px] flex items-center">
              <CapabilityIcons capabilities={capabilities ?? []} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

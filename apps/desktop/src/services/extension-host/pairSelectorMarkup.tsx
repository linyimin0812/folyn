import { renderToStaticMarkup } from 'react-dom/server';
import { PairSelectorPanel } from '@/components/ai/PairSelectorPanel';
import { ProviderIcon } from '@/components/icons/ProviderIcon';
import { findModelInCatalog } from '@/services/modelRegistry/loader';
import type { ProviderEntry } from '@/services/providers/catalog';
import { useModelRegistryStore } from '@/store/modelRegistryStore';

export function pairSelectorMarkup(
  pairs: { provider: string; model: string; label?: string; iconUrl?: string }[],
  entries: ProviderEntry[],
  t: (key: string) => string,
) {
  const providers = new Map(entries.map(entry => [entry.id, entry]));
  const { modelsByProvider } = useModelRegistryStore.getState();
  const items = pairs.map(({ provider, model, label, iconUrl }) => {
    const entry = providers.get(provider)!;
    const info = findModelInCatalog(provider, model)
      ?? modelsByProvider[provider]?.find(m => m.id === model);
    return {
      provider, model, label: label || provider,
      icon: <ProviderIcon entry={entry} t={t} size={14} iconUrl={iconUrl ?? null} />,
      capabilities: info?.capabilities,
    };
  });
  // Only React-escaped display fields and bundled icons cross the iframe boundary.
  return renderToStaticMarkup(<PairSelectorPanel items={items} />);
}
